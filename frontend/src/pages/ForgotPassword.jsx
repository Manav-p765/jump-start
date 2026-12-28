import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiUnavailableMessage, getApiV1Url } from "../config/env";

const inputClass =
  "h-[48px] w-full rounded-2xl border border-[#E1E7EF] px-4 text-sm text-[#0F1729] outline-none focus:border-[#188B8B] transition-colors duration-200";

export default function ForgotPassword() {
  const { t } = useTranslation();
  const location = useLocation();
  const [email, setEmail] = useState(location.state?.email || "");
  const [sentTo, setSentTo] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch(getApiV1Url("/user/auth/forgot-password"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (data.success) setSentTo(email.trim());
      else setError(data.msg || t("auth.resetFailed"));
    } catch {
      setError(apiUnavailableMessage);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white px-5 py-10 sm:py-16">
      <div className="surface-card mx-auto max-w-lg rounded-[24px] p-6 sm:p-10">
        <h1 className="text-3xl font-bold text-[#0F1729]">{t("auth.resetTitle")}</h1>
        {sentTo ? (
          <p role="status" className="mt-4 break-words text-base leading-7 text-[#0F1729]">
            {t("auth.resetSent", { email: sentTo })}
          </p>
        ) : (
          <>
            <p className="mt-3 text-base text-[#65758B]">{t("auth.resetIntro")}</p>
            <form className="mt-6 space-y-5" onSubmit={handleSubmit}>
              <div>
                <label
                  htmlFor="forgot-email"
                  className="mb-2 block text-sm font-semibold text-[#344054]"
                >
                  {t("auth.emailLabel")}
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                  required
                />
              </div>
              {error ? (
                <p role="alert" className="text-sm text-red-600">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-2xl bg-[#0F1729] px-5 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#1E293B] disabled:cursor-not-allowed disabled:opacity-70"
              >
                {loading ? t("auth.resetSending") : t("auth.resetSend")}
              </button>
            </form>
          </>
        )}
        <Link
          to="/login"
          className="mt-6 inline-block text-sm font-semibold text-[#157A7A] hover:underline"
        >
          {t("auth.backToSignIn")}
        </Link>
      </div>
    </div>
  );
}
