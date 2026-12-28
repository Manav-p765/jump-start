import { useContext, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AuthContext } from "../context/AuthContext";
import { apiUnavailableMessage, getApiV1Url } from "../config/env";
import { clearApiCache } from "../utils/apiCache";

const inputClass =
  "h-[48px] w-full rounded-2xl border border-[#E1E7EF] px-4 text-sm text-[#0F1729] outline-none focus:border-[#188B8B] transition-colors duration-200";

const readToken = () =>
  new URLSearchParams(window.location.hash.slice(1)).get("token") || "";

export default function ResetPassword() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { startSession } = useContext(AuthContext);
  const [token] = useState(readToken);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Take the token out of the address bar and browser history.
  useEffect(() => {
    if (window.location.hash) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, []);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError("");
    if (password.length < 6) {
      setError(t("auth.errorPasswordShort"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.resetMismatch"));
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(getApiV1Url("/user/auth/reset-password"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json();
      if (!data.success) {
        setError(data.msg || t("auth.resetFailed"));
        return;
      }
      // Another account may have been signed in on this browser.
      clearApiCache();
      startSession(data.data.user, data.data.auth_token);
      navigate(
        data.data.user.role === "admin" ? "/admin/dashboard" : "/dashboard",
        { replace: true }
      );
    } catch {
      setError(apiUnavailableMessage);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white px-5 py-10 sm:py-16">
      <div className="surface-card mx-auto max-w-lg rounded-[24px] p-6 sm:p-10">
        <h1 className="text-3xl font-bold text-[#0F1729]">{t("auth.resetNewTitle")}</h1>
        {token ? (
          <>
            <p className="mt-3 text-base text-[#65758B]">{t("auth.resetNewIntro")}</p>
            <form className="mt-6 space-y-5" onSubmit={handleSubmit}>
              {[
                ["reset-password", t("auth.passwordLabel"), password, setPassword],
                ["reset-confirm", t("auth.confirmPasswordLabel"), confirm, setConfirm],
              ].map(([id, label, value, setValue]) => (
                <div key={id}>
                  <label
                    htmlFor={id}
                    className="mb-2 block text-sm font-semibold text-[#344054]"
                  >
                    {label}
                  </label>
                  <input
                    id={id}
                    type="password"
                    autoComplete="new-password"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    className={inputClass}
                    required
                  />
                </div>
              ))}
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
                {loading ? t("auth.resetSaving") : t("auth.resetSave")}
              </button>
            </form>
          </>
        ) : (
          <p role="alert" className="mt-4 text-base text-[#0F1729]">
            {t("auth.resetNoToken")}
          </p>
        )}
        <Link
          to="/forgot-password"
          className="mt-6 inline-block text-sm font-semibold text-[#157A7A] hover:underline"
        >
          {t("auth.resetRequestNew")}
        </Link>
      </div>
    </div>
  );
}
