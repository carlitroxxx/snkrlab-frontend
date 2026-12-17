import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement as h, StrictMode, useEffect } from "react";
import { MemoryRouter } from "react-router-dom";
import { EventType, InteractionStatus } from "@azure/msal-browser";
import { MsalContext } from "@azure/msal-react";
import { AuthContext } from "react-oidc-context";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { CLAVE_TELEMETRIA } from "../src/features/analitica/sesionTelemetria.js";

const administrador = { homeAccountId: "admin-uno", name: "Admin uno" };
const otroAdministrador = { homeAccountId: "admin-dos", name: "Admin dos" };
const cliente = { homeAccountId: "cliente", name: "Cliente" };
const sinCognito = { isAuthenticated: false, isLoading: false };

let dom, servidor, App, crearRaiz, PerfilProvider, usePerfil, TelemetriaProvider;
let globalesPrevios;

before(async () => {
    dom = new JSDOM("<!doctype html><body></body>", { url: "https://tienda.example.test/" });
    const globales = {
        window: dom.window,
        document: dom.window.document,
        sessionStorage: dom.window.sessionStorage,
        localStorage: dom.window.localStorage,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    globalesPrevios = Object.fromEntries(Object.keys(globales).map(clave =>
        [clave, Object.getOwnPropertyDescriptor(globalThis, clave)]));
    Object.assign(globalThis, globales);

    servidor = await createServer({
        root: fileURLToPath(new URL("../", import.meta.url)),
        configFile: false,
        envFile: false,
        mode: "test",
        logLevel: "silent",
        plugins: [react()],
        server: { middlewareMode: true, watch: null, ws: false },
        define: {
            "import.meta.env.VITE_WEBSOCKET_URL": JSON.stringify("wss://telemetria.example.test"),
            "import.meta.env.VITE_API_AUTH_URL": JSON.stringify("https://api.example.test/auth"),
            "import.meta.env.VITE_API_PRODUCTOS_URL": JSON.stringify("https://api.example.test/productos"),
            "import.meta.env.VITE_API_PAGO_URL": JSON.stringify("https://api.example.test/pago"),
            "import.meta.env.VITE_API_REPORTES_URL": JSON.stringify("https://api.example.test/reportes"),
            "import.meta.env.VITE_API_RECOMENDACIONES_URL": JSON.stringify("https://api.example.test/recomendaciones"),
        },
    });
    ({ createRoot: crearRaiz } = await import("react-dom/client"));
    ({ default: App } = await servidor.ssrLoadModule("/src/App.jsx"));
    ({ PerfilProvider, usePerfil } = await servidor.ssrLoadModule("/src/features/auth/PerfilContext.jsx"));
    ({ TelemetriaProvider } = await servidor.ssrLoadModule("/src/features/analitica/TelemetriaProvider.jsx"));
});

after(async () => {
    await servidor?.close();
    dom?.window.close();
    for (const [clave, descriptor] of Object.entries(globalesPrevios ?? {})) {
        if (descriptor) Object.defineProperty(globalThis, clave, descriptor);
        else delete globalThis[clave];
    }
});

const guardada = () => JSON.parse(sessionStorage.getItem(CLAVE_TELEMETRIA));
function evento(offset, incremento, productoId = 42, particion = 0) {
    const topico = incremento === 1 ? "snkrlab-navegacion" : "snkrlab-carrito-eventos";
    return { eventoId: `${topico}:${particion}:${offset}`, incremento, productoId, fecha: "2026-11-27T12:00:00Z" };
}

function entorno(t, { esperarPerfil, Contenido = App, catalogo = [], eventosPago = [], eventosVentas = [] } = {}) {
    sessionStorage.clear();
    const contenedor = document.body.appendChild(document.createElement("div"));
    const sockets = [], conexionesPedidas = [];
    const callbacks = new Set();
    let cuentas = [], interaccion = InteractionStatus.None, raiz, rutaInicial;

    const instance = {
        getAllAccounts: () => cuentas,
        getActiveAccount: () => cuentas[0] ?? null,
        acquireTokenSilent: async ({ account, forceRefresh }) => {
            if (forceRefresh) conexionesPedidas.push(account.homeAccountId);
            return { accessToken: `msal-prueba:${account.homeAccountId}`, expiresOn: new Date(Date.now() + 1800000) };
        },
        addEventCallback: callback => { callbacks.add(callback); return callback; },
        removeEventCallback: callback => callbacks.delete(callback),
    };

    class SocketDePrueba {
        constructor() {
            this.solapado = sockets.some(socket => !socket.cerrado);
            sockets.push(this);
        }
        close() { this.cerrado = true; }
        abrir() { this.onopen?.(); }
        enviar(...eventos) { this.onmessage?.({ data: JSON.stringify(eventos) }); }
        interrumpir() { this.onclose?.(); }
    }

    const WebSocketOriginal = globalThis.WebSocket;
    globalThis.WebSocket = SocketDePrueba;
    t.mock.method(globalThis, "fetch", async (url, opciones) => {
        const { pathname } = new URL(url);
        if (pathname === "/pago/webpay/antifraude/eventos") return Response.json(eventosPago);
        if (pathname === "/reportes/ventas/eventos-kafka") return Response.json(eventosVentas);
        if (pathname === "/auth/perfil") {
            await esperarPerfil;
            const esCliente = opciones.headers.Authorization.endsWith(":" + cliente.homeAccountId);
            return Response.json({ roles: [esCliente ? "Cliente" : "Administrador"] });
        }
        if (pathname === "/reportes/resumen") {
            return Response.json({ totalVentas: 0, cantidadOrdenes: 0, unidadesVendidas: 0 });
        }
        if (pathname === "/reportes/exportaciones/ultima") return new Response(null, { status: 204 });
        if (pathname === "/productos") return Response.json(catalogo);
        return Response.json([]);
    });

    async function renderizar() {
        await act(async () => {
            raiz.render(h(StrictMode, null,
                h(MsalContext.Provider, { value: { instance, accounts: cuentas, inProgress: interaccion } },
                    h(AuthContext.Provider, { value: sinCognito },
                        h(MemoryRouter, { initialEntries: [rutaInicial] }, h(Contenido))))));
        });
    }

    async function desmontar() {
        if (raiz) await act(async () => raiz.unmount());
        raiz = null;
    }

    t.after(async () => {
        try {
            await desmontar();
        } finally {
            globalThis.WebSocket = WebSocketOriginal;
            contenedor.remove();
        }
    });

    return {
        sockets, conexionesPedidas, callbacks, contenedor,
        desmontar,
        async montar(ruta = "/", cuenta = null, estado = InteractionStatus.None) {
            rutaInicial = ruta;
            cuentas = cuenta ? [cuenta] : [];
            interaccion = estado;
            raiz = crearRaiz(contenedor);
            await renderizar();
        },
        async autenticar(cuenta, estado = InteractionStatus.None) {
            cuentas = cuenta ? [cuenta] : [];
            interaccion = estado;
            await renderizar();
        },
        async navegar(ruta) {
            const enlace = contenedor.querySelector(`a[href="${ruta}"]`);
            assert.ok(enlace, `Enlace a ${ruta}`);
            await act(async () => enlace.click());
        },
        async filtrarTopico(topico) {
            const selector = contenedor.querySelector(".analiticaEventosBarra select");
            await act(async () => {
                selector.value = topico;
                selector.dispatchEvent(new window.Event("change", { bubbles: true }));
            });
        },
        async cerrarSesion() {
            await act(async () => {
                for (const callback of callbacks) callback({ eventType: EventType.LOGOUT_START });
            });
        },
    };
}

function indicadores(contenedor) {
    return [...contenedor.querySelectorAll(".analiticaMetricas strong")].map(nodo => nodo.textContent);
}

function contadoresKafka(contenedor) {
    return [...contenedor.querySelectorAll(".analiticaTopico strong")].map(nodo => Number(nodo.textContent));
}

function filasKafka(contenedor) {
    const tablas = contenedor.querySelectorAll(".analiticaKafka table");
    assert.equal(tablas.length, 1);
    return [...tablas[0].tBodies[0].rows]
        .filter(fila => fila.cells.length > 1)
        .map(fila => [...fila.cells].map(celda => celda.textContent));
}

function fechaKafka(valor) {
    return new Date(valor).toLocaleString("es-CL", { timeZone: "America/Santiago" });
}

test("abre WebSocket al confirmar el rol de administrador desde el Catálogo", async t => {
    const permiso = Promise.withResolvers();
    const e = entorno(t, { esperarPerfil: permiso.promise });
    await e.montar();
    await e.autenticar(administrador);
    assert.equal(e.sockets.length, 0);
    await act(async () => permiso.resolve());
    assert.match(e.contenedor.textContent, /Catálogo/);
    assert.equal(e.sockets.length, 1);
    assert.equal(guardada().cuentaId, administrador.homeAccountId);
});

test("recibe eventos Kafka en otras rutas y conserva las métricas al volver a Analítica", async t => {
    const e = entorno(t);
    await e.montar("/", administrador);
    const inicio = guardada().inicio;
    const [socket] = e.sockets;
    await act(async () => { socket.abrir(); socket.enviar(evento(1, 1)); });
    await e.navegar("/admin/productos");
    assert.equal(e.contenedor.querySelector("h1").textContent, "Productos");
    await act(async () => socket.enviar(evento(2, 3)));
    await e.navegar("/reportes");
    assert.match(e.contenedor.textContent, /Reportes de ventas/);
    await act(async () => socket.enviar(evento(3, 1), evento(4, 1, 7), evento(5, -1)));
    await e.navegar("/analitica");
    assert.deepEqual(indicadores(e.contenedor), ["3", "1"]);
    const filas = [...e.contenedor.querySelectorAll(".analitica > .reportesTablaContenedor tbody tr")];
    assert.deepEqual(filas.map(fila => [...fila.cells].map(celda => celda.textContent)),
        [["1", "Producto #42", "2"], ["2", "Producto #7", "1"]]);
    assert.deepEqual(contadoresKafka(e.contenedor), [3, 2, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor).map(fila => fila[5]), ["4", "3", "1"]);
    assert.equal(guardada().inicio, inicio);
    assert.ok(e.contenedor.textContent.includes(new Date(inicio).toLocaleString("es-CL")));
    await e.navegar("/");
    await e.navegar("/analitica");
    assert.equal(e.sockets.length, 1);
    assert.ok(!socket.cerrado);
    assert.deepEqual(indicadores(e.contenedor), ["3", "1"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [3, 2, 0, 0]);
    assert.equal(filasKafka(e.contenedor).length, 3);
});

test("consulta Pago y Reportes por separado sin interrumpir el WebSocket", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const topicoVentas = "snkrlab-ventas-registradas";
    const pago = { fecha: "2026-12-16T12:00:00Z", resultado: "BLOQUEADO",
        idCliente: "d2f6db111ff5", particion: 2, offset: "9007199254740993", usuario: "privado-no-renderizar" };
    const venta = { fechaProcesamiento: "2026-07-15T03:38:01Z", ordenId: "9007199254740995", total: 4500,
        topico: topicoVentas, particion: 3, offset: "9007199254740994" };
    const eventosVentas = [venta];
    const e = entorno(t, { eventosPago: [pago], eventosVentas });
    await e.montar("/analitica", administrador);
    assert.deepEqual(contadoresKafka(e.contenedor), [0, 0, 1, 1]);
    const tarjetas = e.contenedor.querySelectorAll(".analiticaTopico");
    assert.match(tarjetas[2].textContent, /HTTP/);
    assert.match(tarjetas[3].textContent, /Productor · Órdenes.*Consumidor · Reportes.*HTTP/);

    await e.filtrarTopico("intentos_pago");
    const tablaPago = e.contenedor.querySelector(".analiticaKafka table");
    assert.deepEqual([...tablaPago.querySelectorAll("th")].map(celda => celda.textContent),
        ["Fecha de procesamiento", "Resultado", "ID cliente", "Partición", "Offset"]);
    const filasPago = [[fechaKafka(pago.fecha), "BLOQUEADO", pago.idCliente, "2", pago.offset]];
    assert.deepEqual(filasKafka(e.contenedor), filasPago);
    assert.doesNotMatch(e.contenedor.textContent, /privado-no-renderizar/);

    eventosVentas.unshift({ ...venta, ordenId: "14", offset: "21" });
    await act(async () => t.mock.timers.tick(1500));
    assert.deepEqual(contadoresKafka(e.contenedor), [0, 0, 1, 2]);
    assert.deepEqual(filasKafka(e.contenedor), filasPago);

    await e.filtrarTopico(topicoVentas);
    const tabla = e.contenedor.querySelector(".analiticaKafka table");
    assert.deepEqual([...tabla.querySelectorAll("th")].map(celda => celda.textContent),
        ["Fecha de procesamiento", "Orden", "Importe", "Partición", "Offset"]);
    assert.deepEqual(filasKafka(e.contenedor).at(-1),
        [fechaKafka(venta.fechaProcesamiento), venta.ordenId, "$4.500", "3", venta.offset]);

    assert.equal(e.sockets.length, 1);
    await act(async () => e.sockets[0].enviar(evento(1, 1)));
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 0, 1, 2]);
    assert.equal(filasKafka(e.contenedor).length, 2);
});

test("distingue los tópicos configurados y filtra la tabla mientras llegan nuevos eventos", async t => {
    const e = entorno(t, { catalogo: [{ id: 42, nombre: "Zapatilla de prueba" }] });
    await e.montar("/analitica", administrador);
    const [navegacion, carrito] = e.contenedor.querySelectorAll(".analiticaTopico");
    assert.match(navegacion.textContent, /snkrlab-navegacion.*snkrlab-ms-productos.*Sin eventos observados/);
    assert.match(carrito.textContent, /snkrlab-carrito-eventos.*snkrlab-ms-carrito.*Sin eventos observados/);
    const selector = e.contenedor.querySelector(".analiticaEventosBarra select");
    assert.deepEqual([...selector.options].map(opcion => opcion.value),
        ["snkrlab-navegacion", "snkrlab-carrito-eventos", "intentos_pago", "snkrlab-ventas-registradas"]);
    assert.equal(selector.value, "snkrlab-navegacion");
    assert.deepEqual(contadoresKafka(e.contenedor), [0, 0, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor), []);

    const [socket] = e.sockets;
    const visto = { ...evento(1, 1), usuarioId: "usuario-privado", accessToken: "token-de-evento" };
    const agregado = evento(7, 3, 42, 2);
    const eliminado = evento("9007199254740993", -1, 7, 2);
    await act(async () => {
        socket.abrir();
        socket.enviar(visto, agregado, eliminado);
    });
    assert.deepEqual(filasKafka(e.contenedor), [
        [fechaKafka(visto.fecha), "snkrlab-navegacion", "PRODUCTO_VISTO", "Zapatilla de prueba", "0", "1"],
    ]);
    assert.ok(!navegacion.textContent.includes("Sin eventos observados"));
    assert.ok(!carrito.textContent.includes("Sin eventos observados"));
    assert.doesNotMatch(e.contenedor.textContent, /usuario-privado|token-de-evento/);
    assert.deepEqual(guardada().metricas.eventosRecientes.at(-1), {
        eventoId: visto.eventoId, incremento: 1, productoId: 42, fecha: new Date(visto.fecha).toISOString(),
    });

    await e.filtrarTopico("snkrlab-carrito-eventos");
    assert.deepEqual(filasKafka(e.contenedor), [
        [fechaKafka(eliminado.fecha), "snkrlab-carrito-eventos", "PRODUCTO_ELIMINADO_CARRITO", "Producto #7", "2", "9007199254740993"],
        [fechaKafka(agregado.fecha), "snkrlab-carrito-eventos", "PRODUCTO_AGREGADO_CARRITO", "Zapatilla de prueba", "2", "7"],
    ]);
    const tardio = { ...evento(2, 1), fecha: "2026-11-26T12:00:00Z" };
    await act(async () => socket.enviar(tardio));
    assert.equal(filasKafka(e.contenedor).length, 2);
    assert.deepEqual(contadoresKafka(e.contenedor), [2, 2, 0, 0]);

    await e.filtrarTopico("snkrlab-navegacion");
    assert.deepEqual(filasKafka(e.contenedor).map(fila => fila[5]), ["2", "1"]);
    assert.equal(filasKafka(e.contenedor)[0][0], fechaKafka(tardio.fecha));
    await e.filtrarTopico("snkrlab-ventas-registradas");
    assert.deepEqual(filasKafka(e.contenedor), []);
});

test("restaura la medición de la misma sesión al recargar y deduplica los eventos previos", async t => {
    const e = entorno(t);
    await e.montar("/analitica", administrador);
    await act(async () => {
        e.sockets[0].abrir();
        e.sockets[0].enviar(evento(1, 1), evento(2, 3));
    });
    const antes = guardada();
    const filasAntes = filasKafka(e.contenedor);
    assert.deepEqual(Object.keys(antes).sort(), ["cuentaId", "inicio", "interrupciones", "metricas"]);
    assert.ok(!sessionStorage.getItem(CLAVE_TELEMETRIA).includes("msal-prueba:"));
    await e.desmontar();
    assert.ok(e.sockets[0].cerrado);
    await e.montar("/analitica", null, InteractionStatus.Startup);
    assert.deepEqual(guardada(), antes);
    assert.equal(e.sockets.length, 1);
    await e.autenticar(administrador);
    assert.equal(e.sockets.length, 2);
    assert.deepEqual(indicadores(e.contenedor), ["1", "1"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 1, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor), filasAntes);
    assert.equal(guardada().inicio, antes.inicio);
    assert.equal(guardada().metricas.ultima, antes.metricas.ultima);
    await act(async () => {
        e.sockets[1].abrir();
        e.sockets[1].enviar(evento(1, 1), evento(2, 3), evento(3, 1));
    });
    assert.deepEqual(indicadores(e.contenedor), ["2", "1"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [2, 1, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor).map(fila => fila[5]), ["3", "1"]);
    assert.deepEqual(guardada().metricas.vistos, ["snkrlab-navegacion:0:1", "snkrlab-carrito-eventos:0:2", "snkrlab-navegacion:0:3"]);
});

test("migra una sesión v1.28.0 mediante los IDs y no crea detalles para registros anteriores", async t => {
    const e = entorno(t);
    const anteriores = [evento(1, 1), evento(2, 3), evento(3, -1)];
    const inicio = Date.now() - 120000;
    const ultima = inicio + 1000;
    sessionStorage.setItem(CLAVE_TELEMETRIA, JSON.stringify({
        cuentaId: administrador.homeAccountId,
        inicio,
        interrupciones: [],
        metricas: {
            visitas: 1, agregados: 1, ultima,
            vistos: anteriores.map(({ eventoId }) => eventoId),
            ranking: [[42, 1]],
        },
    }));
    await e.montar("/analitica", administrador);
    assert.deepEqual(indicadores(e.contenedor), ["1", "1"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 2, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor), []);
    assert.equal(guardada().inicio, inicio);
    assert.equal(guardada().metricas.ultima, ultima);
    assert.deepEqual(guardada().metricas.ranking, [[42, 1]]);

    const [socket] = e.sockets;
    await act(async () => {
        socket.abrir();
        socket.enviar(...anteriores, evento(4, 1));
    });
    assert.deepEqual(indicadores(e.contenedor), ["2", "1"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [2, 2, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor).map(fila => fila[5]), ["4"]);
});

test("conserva 50 filas recientes y deduplica eventos anteriores al historial incluso al recargar", async t => {
    const e = entorno(t);
    await e.montar("/analitica", administrador);
    const [socket] = e.sockets;
    const visto = evento(1, 1);
    const agregados = Array.from({ length: 55 }, (_, indice) => evento(indice, 3));
    await act(async () => {
        socket.abrir();
        socket.enviar(visto, ...agregados);
    });

    const offsets = Array.from({ length: 50 }, (_, indice) => String(54 - indice));
    await e.filtrarTopico("snkrlab-carrito-eventos");
    assert.deepEqual(filasKafka(e.contenedor).map(fila => fila[5]), offsets);
    assert.equal(guardada().metricas.eventosRecientes.length, 50);
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 55, 0, 0]);
    await e.filtrarTopico("snkrlab-navegacion");
    assert.deepEqual(filasKafka(e.contenedor), []);
    assert.match(e.contenedor.textContent, /Sin eventos recientes para este tópico/);

    await e.desmontar();
    await e.montar("/analitica", administrador);
    const reconexion = e.sockets.at(-1);
    await act(async () => {
        reconexion.abrir();
        reconexion.enviar(visto, agregados[0]);
    });
    await e.filtrarTopico("snkrlab-carrito-eventos");
    assert.deepEqual(filasKafka(e.contenedor).map(fila => fila[5]), offsets);
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 55, 0, 0]);
    assert.deepEqual(indicadores(e.contenedor), ["1", "55"]);
});

test("reconecta sin solapar sockets y conserva la medición sin inventar eventos", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const e = entorno(t);
    await e.montar("/analitica", administrador);
    const [socket] = e.sockets;
    await act(async () => {
        socket.abrir();
        socket.enviar(evento(1, 1));
        socket.interrumpir();
    });
    assert.match(e.contenedor.textContent, /Interrumpida: reintentando/);
    await act(async () => t.mock.timers.tick(1000));
    assert.equal(e.sockets.length, 2);
    const reconexion = e.sockets[1];
    assert.ok(!reconexion.solapado);
    await act(async () => reconexion.abrir());
    assert.deepEqual(indicadores(e.contenedor), ["1", "0"]);
    await act(async () => reconexion.enviar(evento(1, 1), evento(2, 3)));
    assert.deepEqual(indicadores(e.contenedor), ["1", "1"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 1, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor).map(fila => fila[5]), ["1"]);
});

test("cierra y borra la medición al comenzar el logout aunque MSAL aún muestre la cuenta", async t => {
    const e = entorno(t);
    await e.montar("/analitica", administrador);
    const [socket] = e.sockets;
    await act(async () => { socket.abrir(); socket.enviar(evento(1, 1), evento(2, 3)); });
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 1, 0, 0]);
    await e.cerrarSesion();
    assert.ok(socket.cerrado);
    assert.equal(e.contenedor.querySelector(".analiticaKafka table"), null);
    assert.equal(guardada(), null);
    await e.autenticar(null);
    await e.autenticar(administrador);
    assert.equal(e.sockets.length, 2);
    assert.equal(guardada().metricas.visitas, 0);
    assert.deepEqual(guardada().metricas.eventosRecientes, []);
    assert.deepEqual(contadoresKafka(e.contenedor), [0, 0, 0, 0]);
});

test("cambiar de administrador descarta los datos de la cuenta anterior", async t => {
    const e = entorno(t);
    await e.montar("/analitica", administrador);
    await act(async () => { e.sockets[0].abrir(); e.sockets[0].enviar(evento(1, 1)); });
    await e.autenticar(otroAdministrador);
    assert.ok(e.sockets[0].cerrado);
    assert.equal(e.sockets.length, 2);
    assert.ok(!e.sockets[1].solapado);
    assert.equal(guardada().cuentaId, otroAdministrador.homeAccountId);
    assert.deepEqual(indicadores(e.contenedor), ["0", "0"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [0, 0, 0, 0]);
    assert.deepEqual(filasKafka(e.contenedor), []);
    await act(async () => { e.sockets[1].abrir(); e.sockets[1].enviar(evento(1, 1)); });
    assert.deepEqual(indicadores(e.contenedor), ["1", "0"]);
    assert.deepEqual(contadoresKafka(e.contenedor), [1, 0, 0, 0]);
});

test("no conecta para anónimos ni clientes y cierra al pasar de administrador a cliente", async t => {
    const e = entorno(t);
    await e.montar();
    assert.equal(e.sockets.length, 0);
    await e.autenticar(cliente);
    assert.ok(e.contenedor.querySelector('a[href="/carrito"]'));
    assert.equal(e.sockets.length, 0);
    await e.autenticar(administrador);
    await e.autenticar(cliente);
    assert.equal(e.sockets.length, 1);
    assert.ok(e.sockets[0].cerrado);
    assert.equal(guardada(), null);
});

test("React StrictMode repite el efecto del proveedor y solo el montaje vigente solicita conexión", async t => {
    const efectos = [];
    function Sonda() {
        useEffect(() => {
            efectos.push("montaje");
            return () => efectos.push("limpieza");
        }, []);
        return null;
    }
    function ConPerfilConfirmado() {
        return usePerfil().esAdministrador ? h(TelemetriaProvider, null, h(Sonda)) : null;
    }
    function Contenido() {
        return h(PerfilProvider, null, h(ConPerfilConfirmado));
    }
    const e = entorno(t, { Contenido });
    await e.montar("/", administrador);
    assert.deepEqual(efectos, ["montaje", "limpieza", "montaje"]);
    assert.deepEqual(e.conexionesPedidas, [administrador.homeAccountId]);
    assert.equal(e.sockets.length, 1);
    assert.equal(e.callbacks.size, 1);
    await act(async () => { e.sockets[0].abrir(); e.sockets[0].enviar(evento(1, 1), evento(1, 1)); });
    assert.equal(guardada().metricas.visitas, 1);
    await e.desmontar();
    assert.ok(e.sockets[0].cerrado);
    assert.equal(e.callbacks.size, 0);
});
