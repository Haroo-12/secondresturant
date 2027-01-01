import { supabase } from "../supabas.js";

const pad = (n) => String(n).padStart(2, "0");

/** Local (Pakistan) date as YYYY-MM-DD. toISOString() UTC deta hai, isliye use nahi kiya. */
export function toLocalDateString(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Purane imports ke liye (Owner panel ka useOwnerData.js yeh import karta hai).
 * Aaj ki local date deta hai.
 */
export function getBusinessDate() {
  return toLocalDateString();
}

/** "2026-11-04" -> 4 (date ka din = Day number) */
export const dayFromDate = (dateStr) => Number(String(dateStr).split("-")[2]);

/** Sabse aakhri closing (ya null) */
export async function getLastClosing() {
  const { data, error } = await supabase
    .from("daily_closings")
    .select("*")
    .order("closed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Current business day ke orders = aakhri closing ke baad ke orders.
 * lastClosing pass karo to dobara query nahi hoti.
 */
export async function getOrdersForCurrentBusinessDay(lastClosing) {
  const last = lastClosing === undefined ? await getLastClosing() : lastClosing;

  // Sirf is business day ke orders (aakhri closing ke baad ke),
  // items ke baghair — summary ke liye sirf ye columns chahiye.
  // Poora database scan nahi hota, chahe lakhon orders hon.
  let query = supabase
    .from("orders")
    .select("id,total,status,payment_method,created_at")
    .order("created_at", { ascending: false });

  if (last) {
    query = query.gt("created_at", last.closed_at);
  }
  // Agar abhi tak koi Daily Closing nahi hui to pehla business day
  // abhi chal raha hai: saare orders isi din ke hain. Sirf aaj ke
  // orders lene se pehle dinon ke orders pehli closing se reh jate.

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

/**
 * Current business day ki info:
 *  - closed: aakhri closing ke baad koi order nahi aaya
 *  - businessDate: open ho to AAJ ki local date, closed ho to closing ki date
 *  - dayNumber: hamesha businessDate ka din (4 Nov -> Day 4)
 */
export async function getCurrentBusinessDay() {
  const lastClosing = await getLastClosing();
  const orders = await getOrdersForCurrentBusinessDay(lastClosing);

  if (lastClosing && orders.length === 0) {
    return {
      closed: true,
      dayNumber: dayFromDate(lastClosing.business_date),
      businessDate: lastClosing.business_date,
      lastClosing,
      orders: [],
    };
  }

  // Din ki date = jis date par din shuru hua (pehla order), band hone ki date nahi.
  // Agar abhi koi order nahi aaya to aaj ki date.
  let businessDate = toLocalDateString();
  if (orders.length > 0) {
    const firstOrderTime = Math.min(...orders.map((o) => new Date(o.created_at).getTime()));
    businessDate = toLocalDateString(new Date(firstOrderTime));
  }
  return {
    closed: false,
    dayNumber: dayFromDate(businessDate),
    businessDate,
    lastClosing,
    orders,
  };
}

export async function isCurrentBusinessDayClosed() {
  const info = await getCurrentBusinessDay();
  return info.closed;
}

/** Calendar date ke orders (local din ki hadood, UTC nahi) */
export async function getOrdersForBusinessDate(businessDate) {
  const start = new Date(`${businessDate}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  const { data, error } = await supabase
    .from("orders")
    .select("id,total,status,payment_method,created_at")
    .gte("created_at", start.toISOString())
    .lt("created_at", end.toISOString())
    .order("created_at", { ascending: false });

  if (error) throw error;
  return data || [];
}

export async function isBusinessDateClosed(businessDate) {
  const { data, error } = await supabase
    .from("daily_closings")
    .select("id")
    .eq("business_date", businessDate)
    .limit(1);
  if (error) throw error;
  return (data || []).length > 0;
}

/**
 * Har order ko uski business date dena (session ki opening date).
 * Session = do closings ke darmiyan ke orders.
 *  - Closed session: closing.business_date (jo Daily Closing History mein dikhti hai)
 *  - Abhi khuli session: uske pehle order ki local date
 * Returns Map(order.id -> "YYYY-MM-DD")
 */
export function mapOrdersToBusinessDates(orders, closings) {
  const sorted = [...(closings || [])]
    .filter((c) => c.closed_at)
    .sort((a, b) => new Date(a.closed_at) - new Date(b.closed_at));
  const closeTimes = sorted.map((c) => new Date(c.closed_at).getTime());

  const result = new Map();
  const openOrders = [];

  for (const order of orders || []) {
    const t = new Date(order.created_at).getTime();
    const idx = closeTimes.findIndex((closeTime) => t <= closeTime);
    if (idx !== -1) {
      result.set(order.id, sorted[idx].business_date);
    } else {
      openOrders.push(order);
    }
  }

  if (openOrders.length > 0) {
    const first = Math.min(...openOrders.map((o) => new Date(o.created_at).getTime()));
    let openDate = toLocalDateString(new Date(first));
    // Closing ke baad ke orders AGLE business day ke hain. Agar closing
    // aaj hi hui ho aur naya order bhi aaj aye, to uski business date
    // closing wali date se takra jati thi aur woh band din ki sales
    // mein jud jata tha. Is liye open din closing ki date ke baad
    // wala din hoga, band din ka hisaab nahi badlega.
    const lastClosingDate = sorted.length ? sorted[sorted.length - 1].business_date : null;
    if (lastClosingDate && openDate <= lastClosingDate) {
      const next = new Date(`${lastClosingDate}T00:00:00`);
      next.setDate(next.getDate() + 1);
      openDate = toLocalDateString(next);
    }
    openOrders.forEach((o) => result.set(o.id, openDate));
  }

  return result;
}

/**
 * Owner panel ke liye business-date ke hisab se summary.
 *  - Band (closed) din: closing mein save hua hisaab hi final hai
 *    (total_sales / total_profit), baad ke orders us din ko nahi badalte.
 *  - Khula din: orders ka sum, profit = sales (expenses closing par ayenge).
 * Returns Map("YYYY-MM-DD" -> {revenue, profit, orders, totalOrders,
 *   completedOrders, pendingOrders, cancelledOrders})
 * orders = cancelled ke baghair count.
 */
export function summarizeByBusinessDate(orders, closings) {
  const businessDates = mapOrdersToBusinessDates(orders, closings);
  const byDate = new Map();
  const bucket = (date) => {
    if (!byDate.has(date)) {
      byDate.set(date, {
        revenue: 0, profit: 0, orders: 0, totalOrders: 0,
        completedOrders: 0, pendingOrders: 0, cancelledOrders: 0,
      });
    }
    return byDate.get(date);
  };

  for (const order of orders || []) {
    const b = bucket(businessDates.get(order.id));
    b.totalOrders += 1;
    if (order.status === "cancelled") { b.cancelledOrders += 1; continue; }
    b.orders += 1;
    b.revenue += Number(order.total || 0);
    if (["delivered", "completed"].includes(order.status)) b.completedOrders += 1;
    if (["pending", "confirmed", "preparing", "out_for_delivery"].includes(order.status)) b.pendingOrders += 1;
  }
  for (const b of byDate.values()) b.profit = b.revenue;

  // Band dinon par closing ka saved hisaab lagao (orders baad mein
  // badle/cancel hon to bhi band din waisa hi rahe jaisa closing par tha).
  const closingByDate = new Map();
  for (const c of closings || []) {
    if (!c.business_date) continue;
    const list = closingByDate.get(c.business_date) || [];
    list.push(c);
    closingByDate.set(c.business_date, list);
  }
  for (const [date, list] of closingByDate) {
    if (list.some((c) => c.total_sales == null)) continue;
    const b = bucket(date);
    const sum = (key) => list.reduce((acc, c) => acc + Number(c[key] || 0), 0);
    b.revenue = sum("total_sales");
    b.profit = list.some((c) => c.total_profit == null)
      ? b.revenue - sum("expenses")
      : sum("total_profit");
    if (list.every((c) => c.total_orders != null)) {
      b.totalOrders = sum("total_orders");
      b.cancelledOrders = sum("cancelled_orders");
      b.orders = b.totalOrders - b.cancelledOrders;
      b.completedOrders = sum("completed_orders");
      b.pendingOrders = sum("pending_orders");
    }
  }
  return byDate;
}

/**
 * Owner range ke liye closings: window ke andar band hone wali saari
 * closings (chahe unki business_date window se pehle ki ho), plus
 * sab se aakhri closing — taake closing ke baad ke orders band din
 * mein na gine jayen.
 */
export async function getClosingsForOwnerRange(windowStartISO) {
  const { data, error } = await supabase
    .from("daily_closings")
    .select("*")
    .gte("closed_at", windowStartISO)
    .order("closed_at", { ascending: false });
  if (error) throw error;
  const closings = data || [];
  const last = await getLastClosing();
  if (last && !closings.some((c) => c.id === last.id)) closings.push(last);
  return closings;
}

export const PROFIT_STATUSES = ["confirmed", "delivered", "completed"];

// Profit ka naya hisaab: item cost nahi hai.
// Manager roz ka total kharcha (expenses) Daily Closing mein haath se dalta hai.
// Profit = Total Sales - Expenses
export function calculateProfit(totalSales, expenses = 0) {
  return Number(totalSales || 0) - Number(expenses || 0);
}

/** Closings se expenses ka total (date range optional, YYYY-MM-DD) */
export function sumExpenses(closings, fromDate, toDate) {
  return (closings || [])
    .filter((c) => (!fromDate || c.business_date >= fromDate) && (!toDate || c.business_date <= toDate))
    .reduce((sum, c) => sum + Number(c.expenses || 0), 0);
}

export function calculateClosingSummary(orders, expenses = 0) {
  const totalOrders = orders.length;
  const completedOrders = orders.filter((o) => ["delivered", "completed"].includes(o.status)).length;
  const pendingOrders = orders.filter((o) =>
    ["pending", "confirmed", "preparing", "out_for_delivery"].includes(o.status)
  ).length;
  const cancelledOrders = orders.filter((o) => o.status === "cancelled").length;

  const validOrders = orders.filter((o) => o.status !== "cancelled");
  const sumBy = (list) => list.reduce((sum, o) => sum + Number(o.total || 0), 0);

  const totalSales = sumBy(validOrders);
  // Database mein payment_method sirf "cod" ya "online" hota hai
  // (POS, table aur website teeno yahi bhejte hain). COD = cash.
  // Pehle yahan sirf "cash" check hota tha, is liye cashSales hamesha
  // 0 aata tha aur Expected Cash = 0 - expenses (negative) ho jata tha.
  const cashSales = sumBy(
    validOrders.filter((o) => o.payment_method === "cod" || o.payment_method === "cash")
  );
  const cardSales = sumBy(validOrders.filter((o) => o.payment_method === "card"));
  const onlineSales = sumBy(validOrders.filter((o) => o.payment_method === "online"));

  const totalProfit = calculateProfit(totalSales, expenses);

  return {
    totalOrders,
    completedOrders,
    pendingOrders,
    cancelledOrders,
    totalSales,
    totalProfit,
    cashSales,
    cardSales,
    onlineSales,
  };
}

/** Closing save karta hai. business_date = aaj, day_number = aaj ka din. */
export async function createDailyClosing(summary, expenses, actualCash, note, closedBy) {
  const info = await getCurrentBusinessDay();
  if (info.closed) throw new Error("This business day is already closed.");

  const expectedCash = summary.cashSales - Number(expenses || 0);
  const difference = Number(actualCash || 0) - expectedCash;

  const { data, error } = await supabase
    .from("daily_closings")
    .insert({
      business_date: info.businessDate,
      day_number: dayFromDate(info.businessDate),
      total_orders: summary.totalOrders,
      completed_orders: summary.completedOrders,
      pending_orders: summary.pendingOrders,
      cancelled_orders: summary.cancelledOrders,
      total_sales: summary.totalSales,
      total_profit: calculateProfit(summary.totalSales, expenses),
      cash_sales: summary.cashSales,
      card_sales: summary.cardSales,
      online_sales: summary.onlineSales,
      expenses: Number(expenses || 0),
      expected_cash: expectedCash,
      actual_cash: Number(actualCash || 0),
      difference,
      note: note || null,
      closed_by: closedBy || null,
    })
    .select()
    .single();

  if (error) throw error;
  return data;
}

/**
 * Closings, nayi pehle.
 * fromDate (YYYY-MM-DD) do to sirf us date se aage ki closings aati hain —
 * owner panel range ke hisab se mangwata hai, saari history nahi.
 */
export async function getDailyClosingsHistory(fromDate) {
  let query = supabase
    .from("daily_closings")
    .select("*")
    .order("closed_at", { ascending: false });
  if (fromDate) query = query.gte("business_date", fromDate);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function getDailyClosingByDate(businessDate) {
  const { data, error } = await supabase
    .from("daily_closings")
    .select("*")
    .eq("business_date", businessDate)
    .order("closed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}