import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { PublicClientApplication, EventType } from "@azure/msal-browser";
import { MsalProvider } from "@azure/msal-react";
import { msalConfig } from "./features/auth/AuthConfig";
import { limpiarMedicion } from "./features/analitica/sesionTelemetria";
import App from "./App.jsx";
import "./estilos.css";
import { AuthProvider } from "react-oidc-context";
import {
    cognitoManager,
    completarInicioCognito,
} from "./features/auth/CognitoConfig";

const msalInstance = new PublicClientApplication(msalConfig);

await msalInstance.initialize();
const accounts = msalInstance.getAllAccounts();
if (accounts.length > 0) {
    msalInstance.setActiveAccount(accounts[0]);
}

msalInstance.addEventCallback((event) => {
    if (event.eventType === EventType.LOGIN_SUCCESS) {
        // La redirección de un nuevo inicio de sesión se resuelve antes de montar App.
        limpiarMedicion();
        if (event.payload?.account) msalInstance.setActiveAccount(event.payload.account);
    }
});

await msalInstance.handleRedirectPromise().catch((error) => {
    console.error("Error procesando el redirect de MSAL:", error);
});

const procesarRetornoCognito =
    sessionStorage.getItem("snkrlab-cognito-login") === "true";

ReactDOM.createRoot(document.getElementById("root")).render(
    <React.StrictMode>
        <MsalProvider instance={msalInstance}>
            <AuthProvider
                userManager={cognitoManager}
                onSigninCallback={completarInicioCognito}
                skipSigninCallback={!procesarRetornoCognito}
            >
                <BrowserRouter
                    basename={import.meta.env.VITE_BASENAME || import.meta.env.BASE_URL || "/"}
                >
                    <App />
                </BrowserRouter>
            </AuthProvider>
        </MsalProvider>
    </React.StrictMode>
);
