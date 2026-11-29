import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { translateErrorCode } from "../api/apiError";
import { toaster } from "../ui/toaster/toasterInstance";

/**
 * Shows the result of the Google re-authentication redirect. The backend sends
 * the browser back to /account-settings?tab=<tab>&stepup=<result>, where
 * <result> is "ok", "password_saved", "password_saved_sessions_kept" or an error
 * code. It is read once from the URL (no router needed) and then removed, so a refresh does not repeat the toast.
 */
export function useStepUpReturnToast() {
    const { t } = useTranslation("account_settings");
    useEffect(() => {
        const url = new URL(window.location.href);
        const result = url.searchParams.get("stepup");
        if (!result) return;
        url.searchParams.delete("stepup");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
        if (result === "ok") {
            toaster.create({ title: t("passkeys.stepUp.confirmedToast"), type: "success" });
        } else if (result === "password_saved") {
            toaster.create({ title: t("changePassword.updatedToast"), type: "success" });
        } else if (result === "password_saved_sessions_kept") {
            toaster.create({ title: t("changePassword.updatedButSessionsNotRevokedToast"), type: "warning" });
        } else {
            toaster.create({ title: translateErrorCode(result) ?? t("passkeys.stepUp.failed"), type: "error" });
        }
    }, [t]);
}
