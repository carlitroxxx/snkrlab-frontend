import { useEffect, useRef, useState } from "react";
import { EventType, InteractionRequiredAuthError } from "@azure/msal-browser";
import { apiRequest } from "../auth/AuthConfig";
import { usePerfil } from "../auth/PerfilContext";
import { useSesion } from "../auth/useSesion";
import { TelemetriaContext } from "./TelemetriaContext";
import { conectarTelemetria, recibir } from "./telemetria";
import { descartarMedicionAjena, guardarMedicion, limpiarMedicion, recuperarMedicion } from "./sesionTelemetria";

const MAX_INTERRUPCIONES = 30;

export function TelemetriaProvider({ children }) {
    const { instance, cuenta, proveedor } = useSesion();
    const { autenticado, esAdministrador, cargando, error } = usePerfil();
    const cuentaId = cuenta?.homeAccountId;
    const cuentaAdmin = proveedor === "microsoft" && autenticado && esAdministrador && !error ? cuentaId : null;
    const [vista, mostrar] = useState(null);
    const detenerActual = useRef(null);

    if (vista && vista.cuentaId !== cuentaAdmin) mostrar(null);

    useEffect(() => {
        // Un arranque aún sin perfil confirmado puede ser una recarga de la misma sesión.
        if (!cargando && !error && !cuentaAdmin) limpiarMedicion();
        else if (cuentaId) descartarMedicionAjena(cuentaId);
    }, [cuentaId, cargando, error, cuentaAdmin]);

    useEffect(() => {
        const callback = instance.addEventCallback(({ eventType }) => {
            if (eventType !== EventType.LOGOUT_START) return;
            detenerActual.current?.();
            limpiarMedicion();
            mostrar(null);
        });
        return () => { if (callback) instance.removeEventCallback(callback); };
    }, [instance]);

    useEffect(() => {
        if (!cuentaAdmin) return;
        let vigente = true;
        let detener;
        const finalizar = () => {
            vigente = false;
            detener?.();
        };
        detenerActual.current = finalizar;

        // Si StrictMode repite el efecto, solo el montaje vigente solicita el token.
        queueMicrotask(() => {
            if (!vigente) return;

            const sesion = recuperarMedicion(cuentaAdmin);
            const { metricas, inicio, interrupciones } = sesion;
            let estado = "Conectando";

            function actualizarVista() {
                mostrar({
                    cuentaId: cuentaAdmin,
                    inicio,
                    estado,
                    interrupciones: [...interrupciones],
                    metricas: {
                        visitas: metricas.visitas,
                        agregados: metricas.agregados,
                        ultima: metricas.ultima,
                        ranking: [...metricas.ranking],
                        kafka: {
                            contadores: { ...metricas.kafka.contadores },
                            recientes: [...metricas.kafka.recientes],
                        },
                    },
                });
            }

            guardarMedicion(sesion);
            detener = conectarTelemetria({
                url: import.meta.env.VITE_WEBSOCKET_URL,
                token: () => {
                    const cuentaActual = instance.getAllAccounts().find(c => c.homeAccountId === cuentaAdmin);
                    if (!cuentaActual) throw new InteractionRequiredAuthError("login_required");
                    return instance.acquireTokenSilent({ ...apiRequest, account: cuentaActual, forceRefresh: true });
                },
                estado: valor => {
                    if (!vigente) return;
                    estado = valor;
                    if (/^(Interrumpida|Renovando|Sesión Azure)/.test(valor)) {
                        interrupciones.push({ fecha: Date.now(), estado: valor });
                        if (interrupciones.length > MAX_INTERRUPCIONES) interrupciones.shift();
                        guardarMedicion(sesion);
                    }
                    actualizarVista();
                },
                mensaje: texto => {
                    if (!vigente || !recibir(metricas, texto)) return;
                    guardarMedicion(sesion);
                    actualizarVista();
                },
            });
            if (!vigente) detener();
        });

        return () => {
            finalizar();
            detenerActual.current = null;
        };
    }, [instance, cuentaAdmin]);

    const datos = cuentaAdmin && vista?.cuentaId === cuentaAdmin ? vista : null;
    return (
        <TelemetriaContext.Provider value={{ autorizada: Boolean(cuentaAdmin), datos }}>
            {children}
        </TelemetriaContext.Provider>
    );
}
