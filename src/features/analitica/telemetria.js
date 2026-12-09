export const TOPICOS_KAFKA = new Map([
    ["snkrlab-navegacion", {
        productor: "snkrlab-ms-productos",
        tipos: { 1: "PRODUCTO_VISTO" },
    }],
    ["snkrlab-carrito-eventos", {
        productor: "snkrlab-ms-carrito",
        tipos: { 3: "PRODUCTO_AGREGADO_CARRITO", "-1": "PRODUCTO_ELIMINADO_CARRITO" },
    }],
]);

export const MAX_EVENTOS_RECIENTES = 50;

export function crearMetricas() {
    return {
        vistos: new Set(),
        visitas: 0,
        agregados: 0,
        ranking: new Map(),
        ultima: null,
        kafka: {
            contadores: Object.fromEntries(Array.from(TOPICOS_KAFKA.keys(), topico => [topico, 0])),
            recientes: [],
        },
    };
}

export function esEventoId(valor) {
    return typeof valor === "string" && /^[\w.-]+:\d+:\d+$/.test(valor);
}

export function interpretarEvento(evento) {
    if (!evento || !esEventoId(evento.eventoId)) return null;
    const { eventoId, productoId, incremento, fecha } = evento;
    if (!Number.isSafeInteger(productoId) || productoId <= 0
        || !Number.isInteger(incremento) || typeof fecha !== "string") return null;

    const [topico, particion, offset] = eventoId.split(":");
    const tipo = TOPICOS_KAFKA.get(topico)?.tipos[incremento];
    const instante = Date.parse(fecha);
    if (!tipo || !Number.isFinite(instante)) return null;

    // Las coordenadas se conservan como texto para mostrar offsets de 64 bits sin redondearlos.
    return { eventoId, topico, particion, offset, tipo, productoId, incremento, fecha: new Date(instante).toISOString() };
}

export function recibir(metricas, texto, ahora = Date.now()) {
    let eventos;
    try { eventos = JSON.parse(texto); } catch { return false; }
    if (!Array.isArray(eventos)) return false;
    const { contadores, recientes } = metricas.kafka;
    let cambio = false;
    for (const dato of eventos) {
        const evento = interpretarEvento(dato);
        if (!evento || metricas.vistos.has(evento.eventoId)) continue;

        const { eventoId, topico, productoId, incremento } = evento;
        metricas.vistos.add(eventoId);
        if (incremento === 1) {
            metricas.visitas++;
            metricas.ranking.set(productoId, (metricas.ranking.get(productoId) || 0) + 1);
        }
        if (incremento === 3) metricas.agregados++;
        contadores[topico]++;
        recientes.unshift(evento);
        if (recientes.length > MAX_EVENTOS_RECIENTES) recientes.pop();
        metricas.ultima = ahora;
        cambio = true;
    }
    return cambio;
}

// Sin logs ni persistencia del token/URL. Dependencias inyectables para pruebas.
export function conectarTelemetria({ url, token, estado, mensaje, Socket = WebSocket,
    programar = setTimeout, cancelar = clearTimeout, ahora = Date.now }) {
    let detenido = false, socket, timer, renovacion, vigilancia, intento = 0;
    const cerrar = () => {
        cancelar(renovacion); cancelar(vigilancia);
        if (socket) {
            socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
            socket.close(); socket = null;
        }
    };
    const reintentar = () => {
        cerrar();
        if (detenido) return;
        estado("Interrumpida: reintentando");
        timer = programar(abrir, Math.min(30000, 1000 * 2 ** Math.min(intento++, 5)));
    };
    async function abrir() {
        if (detenido) return;
        estado("Conectando");
        try {
            const credencial = await token();
            if (detenido) return;
            const vence = Math.min(new Date(credencial.expiresOn).getTime(), ahora() + 7200000);
            if (!credencial.accessToken || !Number.isFinite(vence) || vence - ahora() < 60000) {
                estado("Sesión Azure: vuelve a iniciar sesión"); return;
            }
            const destino = new URL(url);
            destino.searchParams.set("access_token", credencial.accessToken);
            socket = new Socket(destino.toString());
            vigilancia = programar(reintentar, 15000);
            socket.onopen = () => {
                cancelar(vigilancia); intento = 0; estado("Conectada");
                renovacion = programar(() => { cerrar(); estado("Renovando sesión: posible interrupción"); abrir(); },
                    Math.max(1000, vence - ahora() - 60000));
            };
            socket.onmessage = e => { if (ahora() < vence) mensaje(e.data); else reintentar(); };
            socket.onclose = reintentar;
            socket.onerror = reintentar;
        } catch (e) {
            if (detenido) return;
            if (["interaction_required", "login_required", "consent_required"].includes(e?.errorCode)) {
                estado("Sesión Azure: vuelve a iniciar sesión");
            } else reintentar();
        }
    }
    if (!url) estado("Conexión no configurada");
    else {
        try {
            const destino = new URL(url);
            if (destino.protocol !== "wss:" || destino.search || destino.hash || destino.username || destino.password) throw Error();
            abrir();
        } catch { estado("URL WebSocket inválida"); }
    }
    return () => { detenido = true; cancelar(timer); cerrar(); };
}
