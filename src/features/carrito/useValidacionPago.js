import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { EventType } from "@azure/msal-browser";
import { consultarBloqueoPago, consultarValidacion, validarCompra } from "./carritoApi";
import { cognitoManager } from "../auth/CognitoConfig";

export function useValidacionPago(instance, cuenta, continuar, recuperarPendiente) {
    const [estado, setEstado] = useState(null);
    const [bloqueo, setBloqueo] = useState({ estado: "CONSULTANDO" });
    const generacion = useRef(0);
    const sesion = useRef(0);
    const revisionBloqueo = useRef(0);
    const cola = useRef(Promise.resolve());
    const continuarCompra = useEffectEvent((permiso, vigente) => continuar(permiso, vigente));
    const limpiar = useCallback(() => {
        generacion.current++;
        sesion.current++;
        setEstado(null);
    }, []);

    const aplicarBloqueo = useCallback(segundosRestantes => {
        if (!Number.isSafeInteger(segundosRestantes) || segundosRestantes <= 0)
            throw new Error("Bloqueo sin un plazo válido.");
        revisionBloqueo.current++;
        limpiar();
        setBloqueo({ estado: "BLOQUEADO", segundosRestantes, hasta: Date.now() + segundosRestantes * 1000 });
    }, [limpiar]);

    const comprobarBloqueo = useCallback(async () => {
        if (!cuenta) return;
        const revision = ++revisionBloqueo.current;
        setBloqueo({ estado: "CONSULTANDO" });
        try {
            const vista = await consultarBloqueoPago(instance, cuenta);
            if (revision !== revisionBloqueo.current) return;
            if (vista?.segundosRestantes === 0) setBloqueo(null);
            else aplicarBloqueo(vista?.segundosRestantes);
        } catch {
            if (revision === revisionBloqueo.current) setBloqueo({ estado: "ERROR" });
        }
    }, [instance, cuenta, aplicarBloqueo]);

    const alRegresar = useEffectEvent(() => {
        if (document.visibilityState === "visible" &&
            (bloqueo?.estado === "ERROR" || (!bloqueo && !estado?.id && estado?.estado !== "PENDIENTE"))) {
            comprobarBloqueo();
        }
    });

    useEffect(() => {
        const suspender = () => {
            revisionBloqueo.current++;
            limpiar();
            setBloqueo({ estado: "CONSULTANDO" });
        };
        const restaurar = event => {
            if (event.persisted) comprobarBloqueo();
        };
        const alCambiarVisibilidad = () => alRegresar();
        comprobarBloqueo();
        const callback = instance?.addEventCallback?.(({ eventType }) => {
            if (eventType === EventType.LOGOUT_START) suspender();
        });
        window.addEventListener("pagehide", suspender);
        window.addEventListener("pageshow", restaurar);
        document.addEventListener("visibilitychange", alCambiarVisibilidad);
        const quitarCognito = cuenta?.proveedor === "cognito" ? cognitoManager.events.addUserUnloaded(suspender) : null;
        return () => {
            generacion.current++;
            sesion.current++;
            revisionBloqueo.current++;
            window.removeEventListener("pagehide", suspender);
            window.removeEventListener("pageshow", restaurar);
            document.removeEventListener("visibilitychange", alCambiarVisibilidad);
            quitarCognito?.();
            if (callback) instance.removeEventCallback(callback);
        };
    }, [instance, cuenta?.proveedor, limpiar, comprobarBloqueo]);

    const hasta = bloqueo?.hasta;
    useEffect(() => {
        if (hasta == null) return;
        let timer;
        const actualizar = () => {
            const restante = hasta - Date.now();
            if (restante <= 0) {
                comprobarBloqueo();
                return;
            }
            const segundosRestantes = Math.ceil(restante / 1000);
            setBloqueo(actual => actual?.hasta === hasta ? { ...actual, segundosRestantes } : actual);
            timer = setTimeout(actualizar, restante - (segundosRestantes - 1) * 1000);
        };
        actualizar();
        return () => clearTimeout(timer);
    }, [hasta, comprobarBloqueo]);

    function validar() {
        if (bloqueo) return;
        const clave = crypto.randomUUID();
        const turno = ++generacion.current;
        const sesionActual = sesion.current;
        const continuarDesde = Date.now() + 5000;
        setEstado({ estado: "PENDIENTE" });
        cola.current = cola.current.then(async () => {
            if (sesionActual !== sesion.current) return;
            try {
                let vista;
                try { vista = await validarCompra(instance, cuenta, clave); }
                catch (error) {
                    if (sesionActual !== sesion.current) return;
                    if (error.status && error.status < 500) throw error;
                    vista = await validarCompra(instance, cuenta, clave);
                }
                if (!vista?.id) throw new Error("No se recibió la validación.");
                if (turno !== generacion.current) return;
                if (vista.estado === "BLOQUEADO") aplicarBloqueo(vista.segundosRestantes);
                else setEstado({ ...vista, continuarDesde });
            } catch (error) {
                if (turno !== generacion.current) return;
                if (error.status === 409) {
                    recuperarPendiente();
                    return;
                }
                setEstado({ estado: "ERROR", mensaje: "No pudimos verificar el intento. Pulsa Comprar con Webpay para volver a validar." });
            }
        });
    }

    const id = estado?.id;
    const continuarDesde = estado?.continuarDesde;
    const fase = estado?.estado;
    useEffect(() => {
        if (!id || !["PENDIENTE", "AUTORIZADO"].includes(fase) || bloqueo) return;
        let activo = true;
        let timer;
        const turno = generacion.current;
        const vigente = () => turno === generacion.current;
        const leer = async () => {
            if (!activo || !vigente()) return;
            // Revalidar con Pago después del plazo, incluso si antes respondió AUTORIZADO.
            const plazoCumplido = Date.now() >= continuarDesde;
            try {
                const vista = await consultarValidacion(instance, cuenta, id);
                if (!activo || !vigente()) return;
                if (!vista || vista.id !== id) throw new Error();
                if (vista.estado === "BLOQUEADO") {
                    aplicarBloqueo(vista.segundosRestantes);
                    return;
                }
                if (vista.estado === "AUTORIZADO" && plazoCumplido) {
                    setEstado(null);
                    continuarCompra(id, vigente);
                    return;
                }
                setEstado({ ...vista, continuarDesde });
                if (vista.estado !== fase) return;
            } catch {
                if (!activo || !vigente()) return;
                setEstado({ estado: "ERROR", mensaje: "Se perdió la comunicación. Pulsa Comprar con Webpay para volver a validar." });
                return;
            }
            if (fase === "AUTORIZADO") timer = setTimeout(leer, Math.max(0, continuarDesde - Date.now()));
            else timer = setTimeout(leer, 500);
        };
        timer = setTimeout(leer, fase === "AUTORIZADO" ? Math.max(0, continuarDesde - Date.now()) : 300);
        return () => { activo = false; clearTimeout(timer); };
    }, [id, fase, continuarDesde, instance, cuenta, bloqueo, aplicarBloqueo]);

    return { estado, bloqueo, comprobarBloqueo, validar, limpiar };
}
