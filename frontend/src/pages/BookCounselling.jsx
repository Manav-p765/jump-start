import React, { useContext, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import vdIcon from "../assets/vd.svg";
import cllIcon from "../assets/cll.svg";
import prsonIcon from "../assets/prson.svg";
import checkIcon from "../assets/checkk.svg";
import api from "../api/api";
import { AuthContext } from "../context/AuthContext";
import { company } from "../config/company";
import { invalidateApiCache } from "../utils/apiCache";
import { loadRazorpayCheckout } from "../utils/loadRazorpay";
import { formatPaise } from "../utils/money";

function getMonthMatrix(year, month) {
  const firstDay = new Date(year, month, 1).getDay(); // 0-6
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const matrix = [];
  let day = 1 - firstDay;

  for (let w = 0; w < 6; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      if (day < 1 || day > daysInMonth) {
        week.push(null);
      } else {
        week.push(day);
      }
      day++;
    }
    matrix.push(week);
  }
  return matrix;
}

const toDateKey = (year, month, day) =>
  `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

const BookCounselling = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);
  const today = new Date();

  const [sessionType, setSessionType] = useState("video");
  const [currentMonth, setCurrentMonth] = useState(today.getMonth());
  const [currentYear, setCurrentYear] = useState(today.getFullYear());
  const [selectedDate, setSelectedDate] = useState(""); // "YYYY-MM-DD"
  // Price, length and bookable dates, from the server that charges for them.
  const [info, setInfo] = useState(null);
  const [infoFailed, setInfoFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState(null); // { tone, text }
  const [done, setDone] = useState(null); // "booked" | "checking"

  useEffect(() => {
    api
      .get("/v1/user/counselling/info")
      .then((res) => setInfo(res.data.data))
      .catch(() => setInfoFailed(true));
  }, []);

  const formatDate = (key) =>
    new Date(`${key}T00:00:00`).toLocaleDateString(
      i18n.language?.startsWith("gu") ? "gu-IN" : "en-IN",
      { weekday: "short", day: "numeric", month: "long", year: "numeric" }
    );

  const sessionTypes = [
    {
      id: "video",
      title: t("bookCounselling.videoCall"),
      desc: t("bookCounselling.videoCallDesc"),
      icon: vdIcon,
    },
    {
      id: "phone",
      title: t("bookCounselling.phoneCall"),
      desc: t("bookCounselling.phoneCallDesc"),
      icon: cllIcon,
    },
    {
      id: "inperson",
      title: t("bookCounselling.inPerson"),
      desc: t("bookCounselling.inPersonDesc"),
      icon: prsonIcon,
    },
  ];

  const monthMatrix = getMonthMatrix(currentYear, currentMonth);
  const monthLabel = new Date(currentYear, currentMonth).toLocaleString(
    "default",
    {
      month: "long",
      year: "numeric",
    }
  );

  const changeMonth = (dir) => {
    if (dir === "prev") {
      if (currentMonth === 0) {
        setCurrentMonth(11);
        setCurrentYear((y) => y - 1);
      } else {
        setCurrentMonth((m) => m - 1);
      }
    } else {
      if (currentMonth === 11) {
        setCurrentMonth(0);
        setCurrentYear((y) => y + 1);
      } else {
        setCurrentMonth((m) => m + 1);
      }
    }
  };

  const isBookable = (key) => info && key >= info.minDate && key <= info.maxDate;

  const verify = async (response) => {
    try {
      await api.post("/v1/user/counselling/verify", {
        razorpay_order_id: response.razorpay_order_id,
        razorpay_payment_id: response.razorpay_payment_id,
        razorpay_signature: response.razorpay_signature,
      });
      setDone("booked");
    } catch {
      // The money has moved; the payment webhook confirms the booking even
      // when this request fails, so never call it a failure or allow a retry.
      setDone("checking");
    }
    invalidateApiCache("userInit");
    window.scrollTo({ top: 0 });
  };

  const handlePay = async () => {
    if (submitting || !selectedDate) return;
    if (!user) {
      navigate("/login", { state: { from: "/bookcounselling" } });
      return;
    }
    setNotice(null);
    setSubmitting(true);
    const stop = (text, tone = "error") => {
      setNotice({ text, tone });
      setSubmitting(false);
    };

    if (!(await loadRazorpayCheckout())) {
      stop(t("bookCounselling.windowFailed"));
      return;
    }
    let order;
    try {
      const res = await api.post("/v1/user/counselling/reserve", {
        slotDate: selectedDate,
        sessionType,
      });
      order = res.data.data;
    } catch (err) {
      const key = {
        TEST_REQUIRED: "testRequired",
        ALREADY_BOOKED: "alreadyBooked",
        DATE_UNAVAILABLE: "dateUnavailable",
      }[err?.response?.data?.error];
      stop(t(`bookCounselling.${key || "startFailed"}`));
      return;
    }

    new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: company.brandName,
      description: t("bookCounselling.sessionLength", { minutes: order.durationMinutes }),
      image: `${window.location.origin}/jumpstart-icon.png`,
      prefill: { name: user.name, email: user.email, contact: user.mobile },
      theme: { color: "#188B8B" },
      handler: verify,
      modal: {
        ondismiss: () => stop(t("bookCounselling.paymentCancelled"), "info"),
      },
    }).open();
  };

  if (done) {
    return (
      <div className="min-h-[70svh] bg-[#fafafa] px-4 py-16">
        <div role="status" className="max-w-xl mx-auto bg-white border border-slate-200 rounded-xl p-8 text-center">
          <h1 className="text-3xl font-bold text-[#0F1729]">
            {t(done === "booked" ? "bookCounselling.bookingSuccessTitle" : "bookCounselling.checkingTitle")}
          </h1>
          <p className="!text-base text-[#65758B] mt-3">
            {t(done === "booked" ? "bookCounselling.bookingSuccessBody" : "bookCounselling.checkingBody", {
              date: formatDate(selectedDate),
            })}
          </p>
          <Link
            to="/dashboard"
            className="inline-block mt-6 rounded-[14px] bg-[#157A7A] px-6 py-3 text-sm font-semibold text-white hover:bg-teal-700"
          >
            {t("bookCounselling.goToDashboard")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100svh] bg-[#fafafa] px-4 py-8 md:py-12">
      <div className="max-w-6xl mx-auto">
        <div className="mb-8">
          <h1 className="text-3xl md:text-4xl font-bold text-[#0F1729]">
            {t("bookCounselling.pageTitle")}
          </h1>
          <p className="!text-base text-[#65758B] mt-1">
            {t("bookCounselling.pageSubtitle")}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            {/* Session Type */}
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h3 className="text-2xl text-[#0F1729] font-semibold">
                {t("bookCounselling.sessionType")}
              </h3>
              <p className="!text-sm text-[#65758B] mb-8 mt-1">
                {t("bookCounselling.sessionTypeSubtitle")}
              </p>

              <div className="space-y-3">
                {sessionTypes.map((item) => (
                  <button
                    key={item.id}
                    disabled={submitting}
                    onClick={() => setSessionType(item.id)}
                    className={`w-full flex items-center gap-4 p-4 rounded-2xl border text-left transition ${
                      sessionType === item.id
                        ? "border-teal-500 bg-teal-50"
                        : "border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                        sessionType === item.id
                          ? "border-teal-600"
                          : "border-slate-300"
                      }`}
                    >
                      {sessionType === item.id && (
                        <span className="w-2 h-2 rounded-full bg-teal-600" />
                      )}
                    </span>
                    <img src={item.icon} alt={item.title} className="w-6 h-6" />
                    <div className="flex-1 font-inter">
                      <p className="!text-sm !font-medium !text-[#0F1729]">{item.title}</p>
                      <p className="!text-sm !font-medium text-slate-500">{item.desc}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Date */}
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h3 className="text-2xl text-[#0F1729] font-semibold">
                {t("bookCounselling.selectDate")}
              </h3>
              <p className="!text-sm text-[#65758B] mb-8 mt-1">
                {t("bookCounselling.selectDateSubtitle")}
              </p>

              <div className="max-w-sm mx-auto border rounded-xl p-4">
                <div className="flex justify-between items-center mb-3">
                  <button
                    onClick={() => changeMonth("prev")}
                    className="w-8 h-8 rounded-full border-2 border-[#188B8B]"
                  >
                    ‹
                  </button>
                  <p className="!text-sm !text-[#0F1729] !font-medium">{monthLabel}</p>
                  <button
                    onClick={() => changeMonth("next")}
                    className="w-8 h-8 rounded-full border-2 border-[#188B8B]"
                  >
                    ›
                  </button>
                </div>

                <div className="grid grid-cols-7 text-xs text-center text-slate-500 mb-2">
                  {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
                    <div key={d}>{d}</div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1 text-sm">
                  {monthMatrix.map((week, wi) =>
                    week.map((day, di) => {
                      if (!day) return <div key={`${wi}-${di}`} />;

                      const key = toDateKey(currentYear, currentMonth, day);
                      const isSelected = selectedDate === key;
                      const disabled = submitting || !isBookable(key);

                      return (
                        <button
                          key={`${wi}-${di}`}
                          disabled={disabled}
                          onClick={() => setSelectedDate(key)}
                          aria-pressed={isSelected}
                          aria-label={formatDate(key)}
                          className={`h-8 rounded-md transition ${
                            isSelected
                              ? "bg-teal-700 text-white"
                              : disabled
                              ? "text-slate-300 cursor-not-allowed"
                              : "hover:bg-slate-100 text-slate-700"
                          }`}
                        >
                          {day}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

          </div>

          {/* Right Summary */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 h-fit">
            <h3 className="text-2xl text-[#0F1729] font-semibold">
              {t("bookCounselling.sessionDetails")}
            </h3>

            <div className="text-sm space-y-2 mt-2 mb-4 font-inter text-[#0F1729]">
              <div className="flex justify-between">
                <span>{t("bookCounselling.type")}</span>
                <span>{sessionTypes.find((s) => s.id === sessionType).title}</span>
              </div>
              <div className="flex justify-between">
                <span>{t("bookCounselling.date")}</span>
                <span>{selectedDate ? formatDate(selectedDate) : t("bookCounselling.notSelected")}</span>
              </div>
              <div className="flex justify-between">
                <span>{t("bookCounselling.time")}</span>
                <span>{t("bookCounselling.timeByEmail")}</span>
              </div>
            </div>

            <ul className="space-y-3 text-sm font-inter text-[#0F1729]">
              <li className="flex items-center gap-2">
                <img src={checkIcon} alt="" className="w-4 h-4" />
                <span>
                  {info ? t("bookCounselling.sessionLength", { minutes: info.durationMinutes }) : "…"}
                </span>
              </li>
              <li className="flex items-center gap-2">
                <img src={checkIcon} alt="" className="w-4 h-4" />
                <span>{t("bookCounselling.featureExpert")}</span>
              </li>
              <li className="flex items-center gap-2">
                <img src={checkIcon} alt="" className="w-4 h-4" />
                <span>{t("bookCounselling.featureActionPlan")}</span>
              </li>
              <li className="flex items-center gap-2">
                <img src={checkIcon} alt="" className="w-4 h-4" />
                <span>{t("bookCounselling.featureFollowUp")}</span>
              </li>
            </ul>

            <div className="border-t border-[#E1E7EF] mt-4" />

            <div className="flex justify-between mt-4 font-inter">
              <span className="text-base text-[#0F1729] font-semibold">{t("bookCounselling.total")}</span>
              <span className="text-2xl text-[#157A7A] font-bold">
                {info ? formatPaise(info.fee).replace(/\.00$/, "") : "…"}
              </span>
            </div>
            <p className="text-xs text-[#65758B] mt-1 font-inter">
              {t(
                company.showGstBreakdown
                  ? "bookCounselling.inclTaxes"
                  : "bookCounselling.inclTaxesNoGst",
              )}
            </p>

            {notice || infoFailed || info?.bookingOpen === false ? (
              <p
                role="alert"
                className={`mt-4 rounded-xl px-4 py-3 !text-sm ${
                  notice?.tone === "info" ? "bg-slate-100 text-slate-700" : "bg-red-50 text-red-700"
                }`}
              >
                {notice?.text ||
                  t(infoFailed ? "bookCounselling.loadFailed" : "bookCounselling.closed")}
              </p>
            ) : null}

            <button
              type="button"
              onClick={handlePay}
              disabled={!selectedDate || submitting || !info?.bookingOpen}
              className="w-full mt-6 font-semibold text-sm py-3 font-inter rounded-[14px] transition bg-[#F59F0A] text-[#0F1729] hover:bg-amber-500 disabled:cursor-not-allowed disabled:bg-[#facf84] disabled:text-slate-500"
            >
              {t(submitting ? "bookCounselling.booking" : "bookCounselling.confirmAndPay")}
            </button>

            <p className="!text-xs text-[#65758B] text-center mt-3">
              {t("bookCounselling.cancellationNotice")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BookCounselling;
