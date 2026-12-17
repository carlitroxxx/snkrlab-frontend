import { useEffect, useState } from "react";
import { API, apiFetch } from "../../api/httpClient";
import { Precio } from "../../components/Precio";
import { instanteUtc } from "../../fechaChile";
import { useSesion } from "../auth/useSesion";
import { TOPICOS_KAFKA } from "./telemetria";

const TOPICO_PAGO = "intentos_pago";
const TOPICO_VENTAS = "snkrlab-ventas-registradas";
const TOPICOS = [
    ...Array.from(TOPICOS_KAFKA, ([topico, { productor }]) => ({ topico, productor })),
    { topico: TOPICO_PAGO, productor: "snkrlab-ms-pago" },
    { topico: TOPICO_VENTAS, productor: "Órdenes", consumidor: "Reportes" },
];

const COLUMNAS_WEBSOCKET = [
    ["Tópico", evento => evento.topico],
    ["Tipo de evento", evento => evento.tipo],
    ["Producto", (evento, nombreProducto) => nombreProducto(evento.productoId)],
];
const COLUMNAS_PAGO = [
    ["Resultado", evento => evento.resultado],
    ["ID cliente", evento => evento.idCliente ?? "—"],
];
const COLUMNAS_VENTAS = [
    ["Orden", evento => evento.ordenId],
    ["Importe", evento => <Precio valor={evento.total} />],
];

function useEventosConsultados(base, ruta, instance, cuenta) {
    const [consulta, setConsulta] = useState(null);
    useEffect(() => {
        if (!base || !cuenta) return;

        const url = base.replace(/\/$/, "") + ruta;
        const cuentaId = cuenta.homeAccountId;
        let activo = true;
        let solicitud;
        let reintento;

        async function leer() {
            if (!activo) return;
            const controlador = new AbortController();
            solicitud = controlador;
            const limite = setTimeout(() => controlador.abort(), 5000);
            try {
                const eventos = await apiFetch(url, {
                    msalInstance: instance,
                    account: cuenta,
                    signal: controlador.signal,
                });
                if (!Array.isArray(eventos)) throw new Error();
                if (activo) setConsulta({ cuentaId, eventos, estado: "Consulta periódica activa" });
            } catch {
                if (activo) setConsulta(anterior => ({
                    cuentaId,
                    eventos: anterior?.cuentaId === cuentaId ? anterior.eventos : [],
                    estado: "Consulta temporalmente no disponible",
                }));
            } finally {
                clearTimeout(limite);
                if (activo) reintento = setTimeout(leer, 1500);
            }
        }

        queueMicrotask(leer);
        return () => {
            activo = false;
            solicitud?.abort();
            clearTimeout(reintento);
        };
    }, [base, ruta, instance, cuenta]);

    if (base && cuenta && consulta && consulta.cuentaId === cuenta.homeAccountId) return consulta;
    return { eventos: [], estado: base && cuenta ? "Consultando…" : "Consulta no configurada" };
}

export function TopicosKafka({ contadores, recientes, nombreProducto }) {
    const [filtro, setFiltro] = useState(TOPICOS[0].topico);
    const { instance, cuenta } = useSesion();
    const pago = useEventosConsultados(API.pago, "/webpay/antifraude/eventos", instance, cuenta);
    const ventas = useEventosConsultados(API.reportes, "/ventas/eventos-kafka", instance, cuenta);
    const consultas = { [TOPICO_PAGO]: pago, [TOPICO_VENTAS]: ventas };

    const consultaSeleccionada = consultas[filtro];
    const eventos = consultaSeleccionada?.eventos ?? recientes.filter(evento => evento.topico === filtro);
    const columnas = filtro === TOPICO_VENTAS ? COLUMNAS_VENTAS
        : filtro === TOPICO_PAGO ? COLUMNAS_PAGO : COLUMNAS_WEBSOCKET;

    return (
        <section className="analiticaKafka" aria-labelledby="analiticaTopicosKafka">
            <h2 id="analiticaTopicosKafka">Tópicos Kafka</h2>
            <p>Navegación y carrito · Eventos recibidos por WebSocket en esta sesión</p>
            <div className="analiticaTopicos">
                {TOPICOS.map(({ topico, productor, consumidor }) => {
                    const consulta = consultas[topico];
                    const cantidad = consulta?.eventos.length ?? contadores[topico];
                    const estado = consulta?.estado ?? (cantidad > 0 ? "Observado" : "Sin eventos observados");

                    return (
                        <article className="analiticaTopico" key={topico}>
                            <h3>{topico}</h3>
                            <p>
                                Productor · {productor}
                                {consumidor && <><br />Consumidor · {consumidor}</>}
                            </p>
                            <p className="analiticaTopicoResumen">
                                <span><strong>{cantidad}</strong> {consulta ? "recientes" : "recibidos"}</span>
                                <span>{consulta ? "HTTP" : "WebSocket"}</span>
                            </p>
                            <p className="analiticaTopicoEstado">{estado}</p>
                        </article>
                    );
                })}
            </div>

            <div className="analiticaEventosBarra">
                <h3 id="analiticaEventosKafka">Eventos recientes</h3>
                <label>
                    Filtrar por tópico
                    <select value={filtro} onChange={evento => setFiltro(evento.target.value)}>
                        {TOPICOS.map(({ topico }) => <option key={topico} value={topico}>{topico}</option>)}
                    </select>
                </label>
            </div>

            <div className="reportesTablaContenedor" role="region" aria-labelledby="analiticaEventosKafka" tabIndex={0}>
                <table className="reportesTabla analiticaEventosTabla" aria-label={`Eventos recientes de ${filtro}`}>
                    <thead>
                        <tr>
                            <th scope="col">{consultaSeleccionada ? "Fecha de procesamiento" : "Fecha y hora"}</th>
                            {columnas.map(([titulo]) => <th key={titulo} scope="col">{titulo}</th>)}
                            <th scope="col">Partición</th>
                            <th scope="col">Offset</th>
                        </tr>
                    </thead>
                    <tbody>
                        {eventos.length === 0 && (
                            <tr><td colSpan={columnas.length + 3}>Sin eventos recientes para este tópico.</td></tr>
                        )}
                        {eventos.map(evento => {
                            const fecha = filtro === TOPICO_VENTAS ? evento.fechaProcesamiento : evento.fecha;
                            const instante = instanteUtc(fecha);
                            return (
                                <tr key={evento.eventoId ?? `${filtro}:${evento.particion}:${evento.offset}`}>
                                    <td>
                                        <time dateTime={fecha}>
                                            {instante?.toLocaleString("es-CL", { timeZone: "America/Santiago" }) ?? "—"}
                                        </time>
                                    </td>
                                    {columnas.map(([titulo, valor]) => <td key={titulo}>{valor(evento, nombreProducto)}</td>)}
                                    <td>{evento.particion}</td>
                                    <td>{evento.offset}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
