import { useEffect, useState } from "react";
import { TOPICOS_KAFKA } from "./telemetria";
import { API, apiFetch } from "../../api/httpClient";
import { useSesion } from "../auth/useSesion";

export function TopicosKafka({ contadores, recientes, nombreProducto }) {
    const [filtro, setFiltro] = useState("");
    const { instance, cuenta } = useSesion();
    const [pago, setPago] = useState({ eventos: [], estado: "Consulta no configurada" });
    useEffect(() => {
        if (!API.pago || !cuenta) return;
        let activo = true;
        let timer;
        const leer = async () => {
            try {
                const eventos = await apiFetch(API.pago + "/webpay/antifraude/eventos", {
                    msalInstance: instance, account: cuenta, signal: AbortSignal.timeout(5000),
                });
                if (!Array.isArray(eventos)) throw new Error();
                if (activo) setPago({ eventos, estado: "Consulta periódica activa" });
            } catch {
                if (activo) setPago(anterior => ({ ...anterior, estado: "Consulta temporalmente no disponible" }));
            } finally {
                if (activo) timer = setTimeout(leer, 1500);
            }
        };
        leer();
        return () => { activo = false; clearTimeout(timer); };
    }, [instance, cuenta]);
    const eventos = filtro ? recientes.filter(evento => evento.topico === filtro) : recientes;

    return (
        <section className="analiticaKafka" aria-labelledby="analiticaTopicosKafka">
            <h2 id="analiticaTopicosKafka">Tópicos Kafka</h2>
            <p>Navegación y carrito · Eventos recibidos por WebSocket en esta sesión</p>
            <div className="analiticaTopicos">
                {Array.from(TOPICOS_KAFKA, ([topico, { productor }]) => (
                    <article className="analiticaTopico" key={topico}>
                        <h3>{topico}</h3>
                        <p>Productor · {productor}</p>
                        <p className="analiticaTopicoResumen">
                            <span><strong>{contadores[topico]}</strong> recibidos</span>
                            <span>{contadores[topico] > 0 ? "Observado" : "Sin eventos observados"}</span>
                        </p>
                    </article>
                ))}
                <article className="analiticaTopico">
                    <h3>intentos_pago</h3>
                    <p>Productor · snkrlab-ms-pago</p>
                    <p>{pago.estado} · {pago.eventos.length} eventos recientes procesados</p>
                </article>
            </div>

            <div className="analiticaEventosBarra">
                <h3 id="analiticaEventosKafka">Eventos recientes</h3>
                <label>
                    Filtrar por tópico
                    <select value={filtro} onChange={evento => setFiltro(evento.target.value)}>
                        <option value="">Todos los tópicos</option>
                        {Array.from(TOPICOS_KAFKA.keys(), topico => <option key={topico}>{topico}</option>)}
                        <option value="intentos_pago">intentos_pago</option>
                    </select>
                </label>
            </div>

            {(!filtro || filtro === "intentos_pago") && (
                <div className="reportesTablaContenedor">
                    <table className="reportesTabla" aria-label="Intentos de pago por consulta periódica">
                        <thead><tr><th>Fecha de procesamiento</th><th>Resultado</th><th>Partición</th><th>Offset</th></tr></thead>
                        <tbody>{pago.eventos.map(e => (
                            <tr key={e.particion + ":" + e.offset}>
                                <td><time dateTime={e.fecha}>{new Date(e.fecha).toLocaleString("es-CL")}</time></td>
                                <td>{e.resultado}</td><td>{e.particion}</td><td>{e.offset}</td>
                            </tr>
                        ))}</tbody>
                    </table>
                </div>
            )}
            {filtro !== "intentos_pago" && (eventos.length === 0 ? (
                <p>{filtro ? "Sin eventos recientes para este tópico." : "Sin eventos recientes."}</p>
            ) : (
                <div className="reportesTablaContenedor" role="region" aria-labelledby="analiticaEventosKafka" tabIndex={0}>
                    <table className="reportesTabla analiticaEventosTabla" aria-labelledby="analiticaEventosKafka">
                        <thead>
                            <tr>
                                <th scope="col">Fecha y hora</th>
                                <th scope="col">Tópico</th>
                                <th scope="col">Tipo de evento</th>
                                <th scope="col">Producto</th>
                                <th scope="col">Partición</th>
                                <th scope="col">Offset</th>
                            </tr>
                        </thead>
                        <tbody>
                            {eventos.map(evento => (
                                <tr key={evento.eventoId}>
                                    <td><time dateTime={evento.fecha}>{new Date(evento.fecha).toLocaleString("es-CL")}</time></td>
                                    <td>{evento.topico}</td>
                                    <td>{evento.tipo}</td>
                                    <td>{nombreProducto(evento.productoId)}</td>
                                    <td>{evento.particion}</td>
                                    <td>{evento.offset}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ))}
        </section>
    );
}
