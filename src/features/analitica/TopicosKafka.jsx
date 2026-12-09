import { useState } from "react";
import { TOPICOS_KAFKA } from "./telemetria";

export function TopicosKafka({ contadores, recientes, nombreProducto }) {
    const [filtro, setFiltro] = useState("");
    const eventos = filtro ? recientes.filter(evento => evento.topico === filtro) : recientes;

    return (
        <section className="analiticaKafka" aria-labelledby="analiticaTopicosKafka">
            <h2 id="analiticaTopicosKafka">Tópicos Kafka</h2>
            <p>Tópicos configurados · Eventos recibidos en esta sesión</p>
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
            </div>

            <div className="analiticaEventosBarra">
                <h3 id="analiticaEventosKafka">Eventos recientes</h3>
                <label>
                    Filtrar por tópico
                    <select value={filtro} onChange={evento => setFiltro(evento.target.value)}>
                        <option value="">Todos los tópicos</option>
                        {Array.from(TOPICOS_KAFKA.keys(), topico => <option key={topico}>{topico}</option>)}
                    </select>
                </label>
            </div>

            {eventos.length === 0 ? (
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
            )}
        </section>
    );
}
