import { crearMetricas, esEventoId } from "./telemetria.js";

export const CLAVE_TELEMETRIA = "snkrlab:telemetria:v1";

function leerGuardado() {
    try {
        return JSON.parse(sessionStorage.getItem(CLAVE_TELEMETRIA));
    } catch {
        return null;
    }
}

export function limpiarMedicion() {
    try {
        sessionStorage.removeItem(CLAVE_TELEMETRIA);
    } catch {
        // El navegador puede restringir el almacenamiento de la pestaña.
    }
}

export function descartarMedicionAjena(cuentaId) {
    const guardada = leerGuardado();
    if (guardada && guardada.cuentaId !== cuentaId) limpiarMedicion();
}

const enteroNoNegativo = valor => Number.isSafeInteger(valor) && valor >= 0;
const enteroPositivo = valor => enteroNoNegativo(valor) && valor > 0;

export function recuperarMedicion(cuentaId) {
    const guardada = leerGuardado();
    if (guardada?.cuentaId === cuentaId) {
        const { inicio, metricas, interrupciones } = guardada;
        if (enteroNoNegativo(inicio) && metricas &&
            enteroNoNegativo(metricas.visitas) && enteroNoNegativo(metricas.agregados) &&
            (metricas.ultima === null || enteroNoNegativo(metricas.ultima)) &&
            Array.isArray(metricas.vistos) && metricas.vistos.every(esEventoId) &&
            Array.isArray(metricas.ranking) && metricas.ranking.every(par =>
                Array.isArray(par) && par.length === 2 && par.every(enteroPositivo)) &&
            Array.isArray(interrupciones) && interrupciones.every(incidente =>
                enteroNoNegativo(incidente?.fecha) && typeof incidente.estado === "string")) {
            return {
                cuentaId,
                inicio,
                metricas: {
                    visitas: metricas.visitas,
                    agregados: metricas.agregados,
                    ultima: metricas.ultima,
                    vistos: new Set(metricas.vistos),
                    ranking: new Map(metricas.ranking),
                },
                interrupciones,
            };
        }
    }
    return { cuentaId, inicio: Date.now(), metricas: crearMetricas(), interrupciones: [] };
}

export function guardarMedicion({ cuentaId, inicio, metricas, interrupciones }) {
    const { visitas, agregados, ultima, vistos, ranking } = metricas;
    try {
        sessionStorage.setItem(CLAVE_TELEMETRIA, JSON.stringify({
            cuentaId,
            inicio,
            metricas: { visitas, agregados, ultima, vistos: [...vistos], ranking: [...ranking] },
            interrupciones: interrupciones.map(({ fecha, estado }) => ({ fecha, estado })),
        }));
    } catch {
        // Si falla la persistencia, la medición continúa en memoria.
    }
}
