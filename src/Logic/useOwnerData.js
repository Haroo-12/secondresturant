import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../supabas.js";
import {
  getDailyClosingsHistory,
  sumExpenses,
  mapOrdersToBusinessDates,
  toLocalDateString,
} from "./dailyClosing.js";

// Owner panel performance fix:
// Pehle owner panel khulte hi 30 din ke SAARAY orders items ke saath
// mangwata tha, aur har naye order par poora data dobara aata tha.
// Ab sirf chuna hua range load hota hai:
//   daily   = aaj
//   weekly  = pichle 7 din
//   monthly = pichle 30 din
// Orders ke saath items nahi aate, sirf hisaab ke liye zaroori columns.
// Profit ka hisaab waisa hi hai: Profit = Sales - Expenses.
const RANGE_DAYS = { daily: 1, weekly: 7, monthly: 30 };

const useOwnerData = (range = "daily") => {
  const [stats, setStats] = useState({
    totalSales: 0,
    totalOrders: 0,
    completedOrders: 0,
    pendingOrders: 0,
    cancelledOrders: 0,
    profit: null,
    weeklySales: 0,
    monthlySales: 0,
  });
  const [salesByDay, setSalesByDay] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const debounceRef = useRef(null);

  const load = useCallback(
    async (silent = false) => {
      if (!navigator.onLine) {
        setLoading(false);
        return;
      }

      try {
        if (!silent) setLoading(true);
        setError("");

        const days = RANGE_DAYS[range] || 1;
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - (days - 1));
        const startDateStr = toLocalDateString(start);

        // Sirf chune hue range ke orders, items ke baghair.
        const { data: orders, error: ordersError } = await supabase
          .from("orders")
          .select("id,total,status,created_at,payment_status")
          .gte("created_at", start.toISOString())
          .order("created_at", { ascending: false });
        if (ordersError) throw ordersError;

        // Closings bhi sirf isi range ki (expenses ke liye).
        const closings = await getDailyClosingsHistory(startDateStr);

        const allOrders = orders || [];
        const validOrders = allOrders.filter((o) => o.status !== "cancelled");
        const totalSales = validOrders.reduce(
          (sum, o) => sum + Number(o.total || 0),
          0
        );
        const completedOrders = validOrders.filter((o) =>
          ["delivered", "completed"].includes(o.status)
        ).length;
        const pendingOrders = validOrders.filter((o) =>
          ["pending", "confirmed", "preparing", "out_for_delivery"].includes(
            o.status
          )
        ).length;
        const cancelledOrders = allOrders.filter(
          (o) => o.status === "cancelled"
        ).length;

        // Profit = sales - expenses (expenses Daily Closing se aate hain)
        const totalProfit = totalSales - sumExpenses(closings);

        // Chart: range ke har din ki sales (business date ke hisab se,
        // taake raat 12 ke baad ki sales opening wale din mein count hon)
        const orderBusinessDates = mapOrdersToBusinessDates(
          allOrders,
          closings
        );
        const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        const byDay = [];
        for (let i = days - 1; i >= 0; i--) {
          const date = new Date();
          date.setDate(date.getDate() - i);
          const dateStr = toLocalDateString(date);
          const dayOrders = validOrders.filter(
            (o) => orderBusinessDates.get(o.id) === dateStr
          );
          const daySales = dayOrders.reduce(
            (sum, o) => sum + Number(o.total || 0),
            0
          );
          byDay.push({
            label:
              days === 1
                ? dayNames[date.getDay()]
                : days <= 7
                  ? dayNames[date.getDay()]
                  : String(date.getDate()),
            revenue: daySales,
            profit: daySales - sumExpenses(closings, dateStr, dateStr),
            orders: dayOrders.length,
          });
        }

        setStats({
          totalSales,
          totalOrders: allOrders.length,
          completedOrders,
          pendingOrders,
          cancelledOrders,
          profit: totalProfit,
          weeklySales: totalSales,
          monthlySales: totalSales,
        });
        setSalesByDay(byDay);
      } catch (err) {
        console.error("Could not load owner data:", err);
        if (navigator.onLine) {
          setError(err.message || "Could not load owner data.");
        }
      } finally {
        setLoading(false);
      }
    },
    [range]
  );

  useEffect(() => {
    load();

    // Naya order ya daily closing aye to poora database nahi hilta:
    // 1.5 second ruk kar sirf chune hue range ka halka sa refresh hota hai,
    // bina loading screen ke. Ek saath 100 order ayein to bhi ek hi refresh.
    const scheduleRefresh = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => load(true), 1500);
    };

    let channel = null;
    const subscribe = () => {
      if (channel || !navigator.onLine) return;
      channel = supabase
        .channel("owner-dashboard")
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "orders" },
          scheduleRefresh
        )
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "daily_closings" },
          scheduleRefresh
        )
        .subscribe();
    };

    const unsubscribe = () => {
      if (!channel) return;
      supabase.removeChannel(channel);
      channel = null;
    };

    const handleOnline = () => {
      subscribe();
      load(true);
    };

    subscribe();
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", unsubscribe);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      unsubscribe();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", unsubscribe);
    };
  }, [load]);

  return {
    stats,
    salesByDay,
    loading,
    error,
    refresh: load,
  };
};

export default useOwnerData;
