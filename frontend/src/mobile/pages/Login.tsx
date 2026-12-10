import { useState, type FormEvent, type SVGProps } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ApiError } from "@/api/client";
import { RoleMismatchError, useLogin } from "@/api/identity";
import { homeFor } from "@/auth/AuthContext";
import type { Role } from "@/auth/session";
import { paths } from "@/routes";
import { ArrowRightIcon, BriefcaseIcon, EyeIcon, EyeOffIcon, InfoIcon, LockIcon, UserSolidIcon } from "../components/Icons";
import { Soon } from "../ui/States";
import userIcon from "../images/Vector_Icon.png";
import lockIcon from "../images/Lock_Icon.png";
import "./Login.css";

const BUTTON: Record<Role, string> = { customer: "Sign in as Customer", bd: "Sign in as Executive" };

const digits = (v: string) => v.replace(/\D/g, "");
const isMobile = (v: string) => /^[6-9]\d{9}$/.test(digits(v)) && digits(v).length === v.replace(/\s/g, "").length;

const MobileIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" {...p}>
    <path d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm4 17a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM8 5v11h8V5z" />
  </svg>
);
const TickCircle = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" {...p}>
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path d="M7.8 12.3l2.8 2.8 5.6-5.8" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function Brand() {
  return (
    <div className="m-brand">
      <div className="m-brand-logo">LAS</div>
      <div>
        <h2 className="m-brand-name">Loan Assistance System</h2>
        <p className="m-brand-tag">Secure access portal</p>
      </div>
    </div>
  );
}

/** Mobile sign-in: same login call and redirect rules as pages/auth/SignIn.tsx. */
export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const login = useLogin();
  const [role, setRole] = useState<Role>("customer");
  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(false);
  const [errors, setErrors] = useState<{ userId?: string; password?: string }>({});

  const validMobile = isMobile(userId);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!userId.trim()) next.userId = "Please enter your user ID or mobile number";
    if (!password) next.password = "Please enter your password";
    setErrors(next);
    if (next.userId || next.password) return;
    login.mutate(
      // "98765 43210" is typed with a space; vendor user ids never contain one.
      { userId: userId.replace(/\s/g, ""), password, role, remember },
      {
        onSuccess: () => {
          const from = (location.state as { from?: string } | null)?.from;
          const home = homeFor(role);
          navigate(from?.startsWith(home) ? from : home, { replace: true });
        },
        onError: (err) => {
          if (err instanceof RoleMismatchError) setRole(err.actual);
        },
      },
    );
  };

  const serverError =
    login.error instanceof ApiError || login.error instanceof RoleMismatchError
      ? login.error.message
      : login.error
        ? "Could not reach the server. Check your connection and try again."
        : null;

  return (
    <div className="login-page">
      <div className="login-card">
        <Brand />
        <h1 className="login-title">Sign in</h1>
        <p className="login-subtitle">Use your registered mobile number or user ID and password to access your dashboard.</p>

        <div className="role-toggle" role="tablist">
          <button type="button" role="tab" aria-selected={role === "customer"}
            className={`role-tab ${role === "customer" ? "active" : ""}`} onClick={() => setRole("customer")}>
            <UserSolidIcon className="role-icon" />
            <span>Customer</span>
          </button>
          <button type="button" role="tab" aria-selected={role === "bd"}
            className={`role-tab ${role === "bd" ? "active" : ""}`} onClick={() => setRole("bd")}>
            <BriefcaseIcon className="role-icon" />
            <span>BA / Executive</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="form-group">
            <div className="label-row">
              <label htmlFor="userId" className="form-label">User ID or mobile number</label>
            </div>
            <div className={`input-box ${validMobile ? "verified" : ""} ${errors.userId ? "error" : ""}`}>
              {validMobile ? <MobileIcon className="input-mobile" /> : <img src={userIcon} alt="" className="input-icon-img" />}
              <input id="userId" type="text" autoComplete="username" placeholder="e.g. 9876543210 or Executive ID"
                value={userId} onChange={(e) => setUserId(e.target.value)} />
              {validMobile && <TickCircle className="input-ok" />}
            </div>
            {errors.userId && <p className="error-text">{errors.userId}</p>}
          </div>

          <div className="form-group">
            <span className="form-label caps">Method</span>
            <div className="method-toggle" role="radiogroup" aria-label="Sign in method">
              <button type="button" role="radio" aria-checked className="method-btn active">
                <LockIcon />
                <span>Password</span>
                <TickCircle className="method-tick" />
              </button>
              <button type="button" role="radio" aria-checked={false} disabled className="method-btn"
                style={{ opacity: 0.6, cursor: "not-allowed" }} title="Coming soon">
                <MobileIcon width="15" height="15" />
                <span>Login with OTP</span>
                <Soon>Soon</Soon>
              </button>
            </div>
          </div>

          <div className="form-group">
            <div className="label-row">
              <label htmlFor="password" className="form-label">Password</label>
              <Link to={paths.resetPassword} className="m-link">Reset password?</Link>
            </div>
            <div className={`input-box ${errors.password ? "error" : ""}`}>
              <img src={lockIcon} alt="" className="input-icon-img" />
              <input id="password" type={showPassword ? "text" : "password"} autoComplete="current-password"
                placeholder="••••••••••••" value={password} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" className="eye-btn" aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword((s) => !s)}>
                {showPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
            {errors.password && <p className="error-text">{errors.password}</p>}
          </div>

          <label className="checkbox-row">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            <span>Keep me signed in</span>
          </label>

          {serverError && (
            <p className="error-text" role="alert" style={{ marginBottom: 12 }}>
              {serverError}
            </p>
          )}

          <button type="submit" className="btn-primary" disabled={login.isPending}>
            {login.isPending ? "Signing in…" : BUTTON[role]} <ArrowRightIcon />
          </button>
        </form>

        {role === "customer" && (
          <div className="info-box">
            <InfoIcon className="info-icon" />
            <p>New customer? Your BA creates your account and sends your login details by email.</p>
          </div>
        )}
      </div>
      <p className="login-footer">Use the user ID registered with LAS.</p>
    </div>
  );
}
