import { crearMetricas, esEventoId, interpretarEvento, MAX_EVENTOS_RECIENTES } from "./telemetria.js";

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

function restaurarMetricas(guardadas) {
    const metricas = crearMetricas();
    metricas.visitas = guardadas.visitas;
    metricas.agregados = guardadas.agregados;
    metricas.ultima = guardadas.ultima;
    metricas.ranking = new Map(guardadas.ranking);
    metricas.vistos = new Set(guardadas.vistos);

    // El registro de deduplicación de v1 también permite reconstruir los contadores Kafka.
    const { contadores, recientes } = metricas.kafka;
    for (const eventoId of metricas.vistos) {
        const [topico] = eventoId.split(":", 1);
        if (Object.hasOwn(contadores, topico)) contadores[topico]++;
    }

    if (Array.isArray(guardadas.eventosRecientes)) {
        const ids = new Set();
        for (const dato of guardadas.eventosRecientes.slice(0, MAX_EVENTOS_RECIENTES)) {
            const evento = interpretarEvento(dato);
            if (!evento || !metricas.vistos.has(evento.eventoId) || ids.has(evento.eventoId)) continue;
            ids.add(evento.eventoId);
            recientes.push(evento);
        }
    }
    return metricas;
}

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
                metricas: restaurarMetricas(metricas),
                interrupciones,
            };
        }
    }
    return { cuentaId, inicio: Date.now(), metricas: crearMetricas(), interrupciones: [] };
}

export function guardarMedicion({ cuentaId, inicio, metricas, interrupciones }) {
    const { visitas, agregados, ultima, vistos, ranking, kafka } = metricas;
    try {
        sessionStorage.setItem(CLAVE_TELEMETRIA, JSON.stringify({
            cuentaId,
            inicio,
            metricas: {
                visitas,
                agregados,
                ultima,
                vistos: [...vistos],
                ranking: [...ranking],
                eventosRecientes: kafka.recientes.map(({ eventoId, productoId, incremento, fecha }) =>
                    ({ eventoId, productoId, incremento, fecha })),
            },
            interrupciones: interrupciones.map(({ fecha, estado }) => ({ fecha, estado })),
        }));
    } catch {
        // Si falla la persistencia, la medición continúa en memoria.
    }
}
