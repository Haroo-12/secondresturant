import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../supabas.js";
import {
  getClosingsForOwnerRange,
  summarizeByBusinessDate,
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

        // Closings window ke hisab se: band din ka hisaab closing
        // wala hi rahega, closing ke baad ke orders agle din ke hain.
        const closings = await getClosingsForOwnerRange(start.toISOString());
        const byDate = summarizeByBusinessDate(orders || [], closings);
        const todayStr = toLocalDateString();

        // Sirf range ke business din ginno (aaj se aage wala khula din,
        // jo closing ke baad shuru hua, is range mein nahi aata).
        const inRange = [...byDate.entries()]
          .filter(([date]) => date >= startDateStr && date <= todayStr)
          .map(([, b]) => b);
        const sumField = (key) => inRange.reduce((acc, b) => acc + b[key], 0);
        const totalSales = sumField("revenue");
        const totalProfit = sumField("profit");
        const completedOrders = sumField("completedOrders");
        const pendingOrders = sumField("pendingOrders");
        const cancelledOrders = sumField("cancelledOrders");
        const totalOrders = sumField("totalOrders");

        // Chart: range ke har business din ki sales
        const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        const byDay = [];
        for (let i = days - 1; i >= 0; i--) {
          const date = new Date();
          date.setDate(date.getDate() - i);
          const dateStr = toLocalDateString(date);
          const b = byDate.get(dateStr);
          byDay.push({
            label:
              days === 1
                ? dayNames[date.getDay()]
                : days <= 7
                  ? dayNames[date.getDay()]
                  : String(date.getDate()),
            revenue: b ? b.revenue : 0,
            profit: b ? b.profit : 0,
            orders: b ? b.orders : 0,
          });
        }

        setStats({
          totalSales,
          totalOrders,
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
