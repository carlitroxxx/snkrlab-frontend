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
const evento = (offset, incremento, productoId = 42) => ({
    eventoId: `topic:0:${offset}`, incremento, productoId, fecha: "2026-11-27T12:00:00Z",
});

function entorno(t, { esperarPerfil, Contenido = App } = {}) {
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
        if (pathname === "/auth/perfil") {
            await esperarPerfil;
            const esCliente = opciones.headers.Authorization.endsWith(":" + cliente.homeAccountId);
            return Response.json({ roles: [esCliente ? "Cliente" : "Administrador"] });
        }
        if (pathname === "/reportes/resumen") {
            return Response.json({ totalVentas: 0, cantidadOrdenes: 0, unidadesVendidas: 0 });
        }
        if (pathname === "/reportes/exportaciones/ultima") return new Response(null, { status: 204 });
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

test("recibe eventos en otras rutas y conserva los dos contadores, ranking e inicio al volver a Analítica", async t => {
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
    const filas = [...e.contenedor.querySelectorAll(".analitica tbody tr")];
    assert.deepEqual(filas.map(fila => [...fila.cells].map(celda => celda.textContent)),
        [["1", "Producto #42", "2"], ["2", "Producto #7", "1"]]);
    assert.equal(guardada().inicio, inicio);
    assert.ok(e.contenedor.textContent.includes(new Date(inicio).toLocaleString("es-CL")));
    await e.navegar("/");
    await e.navegar("/analitica");
    assert.equal(e.sockets.length, 1);
    assert.ok(!socket.cerrado);
    assert.deepEqual(indicadores(e.contenedor), ["3", "1"]);
});

test("restaura la medición de la misma sesión al recargar y deduplica los eventos previos", async t => {
    const e = entorno(t);
    await e.montar("/analitica", administrador);
    await act(async () => {
        e.sockets[0].abrir();
        e.sockets[0].enviar(evento(1, 1), evento(2, 3));
    });
    const antes = guardada();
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
    assert.equal(guardada().inicio, antes.inicio);
    assert.equal(guardada().metricas.ultima, antes.metricas.ultima);
    await act(async () => {
        e.sockets[1].abrir();
        e.sockets[1].enviar(evento(1, 1), evento(2, 3), evento(3, 1));
    });
    assert.deepEqual(indicadores(e.contenedor), ["2", "1"]);
    assert.deepEqual(guardada().metricas.vistos, ["topic:0:1", "topic:0:2", "topic:0:3"]);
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
});

test("cierra y borra la medición al comenzar el logout aunque MSAL aún muestre la cuenta", async t => {
    const e = entorno(t);
    await e.montar("/", administrador);
    const [socket] = e.sockets;
    await act(async () => { socket.abrir(); socket.enviar(evento(1, 1)); });
    await e.cerrarSesion();
    assert.ok(socket.cerrado);
    assert.equal(guardada(), null);
    await e.autenticar(null);
    await e.autenticar(administrador);
    assert.equal(e.sockets.length, 2);
    assert.equal(guardada().metricas.visitas, 0);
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
    await act(async () => { e.sockets[1].abrir(); e.sockets[1].enviar(evento(1, 1)); });
    assert.deepEqual(indicadores(e.contenedor), ["1", "0"]);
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
