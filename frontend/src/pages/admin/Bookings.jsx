import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CalendarClock, ChevronDown, Search } from "lucide-react";
import api from "../../api/api";
import { TableSkeleton } from "../../components/admin/Skeletons";

const STATES = {
  needs_time: { label: "adminBookings.needsTime", style: "bg-rose-50 text-rose-700 border-rose-100" },
  upcoming: { label: "adminBookings.upcoming", style: "bg-emerald-50 text-emerald-700 border-emerald-100" },
  past: { label: "adminBookings.past", style: "bg-slate-100 text-slate-600 border-slate-200" },
  cancelled: { label: "adminBookings.cancelled", style: "bg-amber-50 text-amber-700 border-amber-100" },
};

const TYPES = {
  video: "bookCounselling.videoCall",
  phone: "bookCounselling.phoneCall",
  inperson: "bookCounselling.inPerson",
};

const COLUMNS = ["session", "student", "phone", "type", "amount", "paymentId", "status"];

const TH = "px-3 py-4 text-[10.5px] font-bold text-gray-400 uppercase tracking-wider";
const TD = "px-3 py-4 align-middle";

// Set or change the time of one booking. Saving emails the student.
const TimeEditor = ({ row, onSaved }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(!row.slotLabel);
  const [time, setTime] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.patch(`/v1/admin/bookings/${row.id}/time`, { time });
      setOpen(false);
      onSaved(res.data.data);
    } catch (err) {
      window.alert(err?.response?.data?.msg || t("adminBookings.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs font-semibold text-[#157A7A] underline">
        {t("adminBookings.change")}
      </button>
    );
  }
  return (
    <form onSubmit={save} className="mt-1 flex items-center gap-2">
      <input
        type="time"
        required
        value={time}
        onChange={(e) => setTime(e.target.value)}
        aria-label={t("adminBookings.setTime")}
        className="rounded-lg border border-gray-200 px-2 py-1 text-xs"
      />
      <button type="submit" disabled={saving} className="whitespace-nowrap rounded-lg bg-[#157A7A] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60">
        {t(saving ? "adminBookings.saving" : "adminBookings.save")}
      </button>
    </form>
  );
};

const Bookings = () => {
  const { t } = useTranslation();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState("");
  const [query, setQuery] = useState("");
  const [state, setState] = useState("all");

  useEffect(() => {
    api
      .get("/v1/admin/bookings")
      .then((res) => setRows(res?.data?.data?.rows || []))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (state === "all" || row.state === state) &&
        [row.name, row.email, row.phone, row.jumpstartId, row.paymentId].some((v) =>
          v.toLowerCase().includes(q)
        )
    );
  }, [rows, query, state]);
  const waiting = rows.filter((row) => row.state === "needs_time").length;

  const handleSaved = ({ row: next, emailed }) => {
    setRows((prev) => prev.map((row) => (row.id === next.id ? next : row)));
    setSaved(emailed ? "adminBookings.savedEmailed" : "adminBookings.savedNotEmailed");
  };

  return (
    <div className="flex flex-col gap-6 p-6 md:p-8 max-w-[1440px] mx-auto w-full">
      <div>
        <h1 className="text-3xl font-bold text-gray-900 tracking-tight">{t("adminBookings.heading")}</h1>
        <p className="text-gray-400 text-sm font-medium">{t("adminBookings.subtitle")}</p>
      </div>

      {waiting > 0 ? (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
          <CalendarClock size={18} className="mt-0.5 shrink-0" />
          {t("adminBookings.needsTimeNotice", { total: waiting })}
        </div>
      ) : null}
      {saved ? (
        <p role="status" className="rounded-xl bg-teal-50 px-4 py-3 !text-sm font-medium text-teal-800">{t(saved)}</p>
      ) : null}

      <div className="flex flex-col md:flex-row gap-4 items-center">
        <div className="relative flex-1 w-full">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("adminBookings.search")}
            aria-label={t("adminBookings.search")}
            className="w-full pl-11 pr-4 py-2.5 bg-white border border-gray-100 rounded-xl text-sm"
          />
        </div>
        <div className="relative w-full md:w-48">
          <select
            value={state}
            onChange={(e) => setState(e.target.value)}
            aria-label={t("adminBookings.status")}
            className="w-full appearance-none bg-white border border-gray-100 rounded-xl px-4 py-2.5 text-sm"
          >
            <option value="all">{t("adminBookings.allStatuses")}</option>
            {Object.entries(STATES).map(([key, { label }]) => (
              <option key={key} value={key}>{t(label)}</option>
            ))}
          </select>
          <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" size={16} />
        </div>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-gray-50 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left">
            <thead>
              <tr className="border-b border-gray-50 bg-gray-50/20">
                {COLUMNS.map((key) => (
                  <th key={key} className={TH}>{t(`adminBookings.${key}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {loading ? (
                <tr><td colSpan={7} className="p-0 border-none"><TableSkeleton rows={5} cols={7} /></td></tr>
              ) : visible.length > 0 ? (
                visible.map((row) => (
                  <tr key={row.id} className={row.state === "needs_time" ? "bg-rose-50/40" : "hover:bg-gray-50/50"}>
                    <td className={`${TD} whitespace-nowrap`}>
                      <div className="text-[13px] font-bold text-gray-900">{row.slotDate}</div>
                      <div className="text-[11px] text-gray-500">
                        {t("adminBookings.slot", {
                          time: row.slotLabel || t("adminBookings.noTime"),
                          minutes: row.durationMinutes,
                        })}
                      </div>
                      {row.state === "needs_time" || row.state === "upcoming" ? (
                        <TimeEditor key={row.slotLabel} row={row} onSaved={handleSaved} />
                      ) : null}
                    </td>
                    <td className={TD}>
                      <div className="text-[13px] font-bold text-gray-900">{row.name}</div>
                      <div className="text-[11px] text-gray-500 break-all">{row.email}</div>
                    </td>
                    <td className={`${TD} text-[13px] text-gray-800 whitespace-nowrap`}>{row.phone || "—"}</td>
                    <td className={`${TD} text-[13px] text-gray-800`}>
                      {TYPES[row.sessionType] ? t(TYPES[row.sessionType]) : row.sessionType}
                    </td>
                    <td className={`${TD} text-[13px] text-gray-900 whitespace-nowrap font-bold`}>
                      {row.amountLabel}
                      {row.refundedLabel ? (
                        <div className="text-[11px] font-semibold text-rose-700">
                          {t("adminBookings.refunded", { amount: row.refundedLabel })}
                        </div>
                      ) : null}
                    </td>
                    <td className={`${TD} text-[11px] text-gray-500`}>{row.paymentId || "—"}</td>
                    <td className={TD}>
                      <span className={`inline-block whitespace-nowrap px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${STATES[row.state].style}`}>
                        {t(STATES[row.state].label)}
                      </span>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7} className="px-3 py-12 text-center text-gray-500">
                    {t(failed ? "adminBookings.loadFailed" : "adminBookings.empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default Bookings;
