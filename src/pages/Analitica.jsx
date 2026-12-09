import { useEffect, useState } from "react";
import { Layout } from "../components/Layout";
import { listarProductos } from "../features/productos/productosApi";
import { useTelemetria } from "../features/analitica/TelemetriaContext";
import { TopicosKafka } from "../features/analitica/TopicosKafka";
import { Boton } from "../components/Boton";

const fecha = valor => valor ? new Date(valor).toLocaleString("es-CL") : "Sin eventos";

export function Analitica() {
    const { autorizada, datos } = useTelemetria();
    if (!autorizada) return <Layout><p>Esta sección requiere una sesión administrativa de Azure.</p></Layout>;
    if (!datos) return <Layout><p role="status">Preparando telemetría...</p></Layout>;
    return <Dashboard {...datos} />;
}

function Dashboard({ metricas, inicio, estado, interrupciones }) {
    const [catalogo, setCatalogo] = useState([]);
    const [errorCatalogo, setErrorCatalogo] = useState(false);
    const [intentoCatalogo, setIntentoCatalogo] = useState(0);
    useEffect(() => {
        let activo = true;
        listarProductos().then(datos => {
            if (activo) { setCatalogo(Array.isArray(datos) ? datos : []); setErrorCatalogo(!Array.isArray(datos)); }
        }).catch(() => { if (activo) setErrorCatalogo(true); });
        return () => { activo = false; };
    }, [intentoCatalogo]);
    const ranking = [...metricas.ranking].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const nombreProducto = id => catalogo.find(p => p.id === id)?.nombre || `Producto #${id}`;
    return <Layout><section className="analitica">
        <header><p className="analiticaEtiqueta">ADMINISTRACIÓN · EN TIEMPO REAL</p><h1>Analítica de navegación</h1>
            <p role="status"><span className={estado === "Conectada" ? "analiticaActivo" : ""}>●</span> {estado}</p></header>
        <p>Medición de la sesión desde {fecha(inicio)}. Último evento recibido: {fecha(metricas.ultima)}.</p>
        {interrupciones.length > 0 && (
            <p role="status"><strong>Advertencia.</strong> Las interrupciones de conexión pueden haber dejado métricas incompletas.</p>
        )}
        <div className="analiticaMetricas">
            <article><h2>Visitas a productos</h2><strong>{metricas.visitas}</strong><p>Eventos de visualización recibidos</p></article>
            <article><h2>Agregados al carrito</h2><strong>{metricas.agregados}</strong><p>Eventos de agregado, no unidades ni ventas</p></article>
        </div>
        <h2>Productos más vistos</h2>
        {errorCatalogo && <p role="alert">No se pudo cargar el catálogo; se muestran los identificadores. <Boton onClick={() => setIntentoCatalogo(n => n + 1)}>Reintentar catálogo</Boton></p>}
        {ranking.length === 0 ? <p>Aún no se han recibido visitas a productos.</p> :
            <div className="reportesTablaContenedor"><table className="reportesTabla">
                <thead><tr><th scope="col">Posición</th><th scope="col">Producto</th><th scope="col">Visitas</th></tr></thead>
                <tbody>{ranking.map(([id, visitas], indice) => <tr key={id}><td>{indice + 1}</td>
                    <td>{nombreProducto(id)}</td><td>{visitas}</td></tr>)}</tbody>
            </table></div>}
        <TopicosKafka {...metricas.kafka} nombreProducto={nombreProducto} />
    </section></Layout>;
}
