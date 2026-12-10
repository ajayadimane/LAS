import { Link } from "react-router-dom";
import { paths } from "@/routes";
import { Soon } from "../ui/States";
import "./ResetPassword.css";

/**
 * Self-service reset has no backend yet (the web page is a stub too), so the
 * mobile screen says so rather than pretending to send a code.
 */
export default function ResetPassword() {
  return (
    <div className="reset-page">
      <div className="reset-container">
        <div className="reset-brand">
          <div className="reset-logo">LAS</div>
          <span className="reset-brand-name">LAS</span>
        </div>
        <p className="reset-step">
          <Soon />
        </p>
        <h1 className="reset-title">Reset password</h1>
        <p className="reset-subtitle">
          Resetting your password from the app is coming soon. Until then, ask your Business Associate to help you
          get a new password.
        </p>
        <Link to={paths.signIn} className="reset-btn" style={{ display: "flex", alignItems: "center", justifyContent: "center", textDecoration: "none" }}>
          Back to sign in
        </Link>
      </div>
    </div>
  );
}
