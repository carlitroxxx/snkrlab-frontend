import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement as h } from "react";
import { MemoryRouter } from "react-router-dom";
import { EventType, InteractionStatus } from "@azure/msal-browser";
import { MsalContext } from "@azure/msal-react";
import { AuthContext } from "react-oidc-context";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

let dom, servidor, App, crearRaiz, previos;
const cuenta = { homeAccountId: "cliente-prueba", name: "Cliente de prueba" };
const clave = "snkrlab:checkout:" + cuenta.homeAccountId;
const articulo = { id: 1, productoId: 42, nombreProducto: "Producto de prueba", cantidad: 1, precioUnitario: 1000, subtotal: 1000 };
const compra = (id, ordenId, estado) => ({
    checkoutId: "12345678-1234-1234-1234-" + String(id).padStart(12, "0"), estado, ordenId,
    articulos: [articulo], importePago: 1000,
    ...(estado === "PAGO_INCIERTO" ? { intentoId: "intento-" + id, referenciaPago: "WEBPAY" } : {}),
});
const pagoA = compra(50, 64, "PAGO_INCIERTO");
const pagoB = compra(52, 66, "PAGO_INCIERTO");
const borradores = [compra(53, 67, "ORDEN_PENDIENTE"), compra(51, 65, "ORDEN_PENDIENTE"), compra(44, 58, "ORDEN_PENDIENTE")];

before(async () => {
    dom = new JSDOM("<!doctype html><body></body>", { url: "https://tienda.example.test/" });
    const globales = { window: dom.window, document: dom.window.document,
        localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true };
    previos = Object.fromEntries(Object.keys(globales).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    Object.assign(globalThis, globales);
    servidor = await createServer({
        root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, envFile: false,
        mode: "test", logLevel: "silent", plugins: [react()],
        server: { middlewareMode: true, watch: null, ws: false },
        define: Object.fromEntries(["AUTH", "PRODUCTOS", "CARRITO", "ORDENES"].map(s =>
            ["import.meta.env.VITE_API_" + s + "_URL", JSON.stringify("https://api.example.test/" + s.toLowerCase())])),
    });
    ({ createRoot: crearRaiz } = await import("react-dom/client"));
    ({ default: App } = await servidor.ssrLoadModule("/src/App.jsx"));
});
after(async () => {
    await servidor?.close();
    dom?.window.close();
    for (const [k, descriptor] of Object.entries(previos)) {
        if (descriptor) Object.defineProperty(globalThis, k, descriptor);
        else delete globalThis[k];
    }
});

async function entorno(t, { operacion, pendientes = [], fallaRed = false, historico = "APROBADO",
    consultar, responderValidacion, responderBloqueo, responderPendientes, reloj = false, rutaInicial = "/carrito",
    productos = [articulo] } = {}) {
    if (reloj) t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    localStorage.clear(); sessionStorage.clear();
    if (operacion) localStorage.setItem(clave, JSON.stringify(operacion));
    const llamadas = [];
    const validaciones = new Map();
    const formularios = [];
    const callbacks = new Set();
    t.mock.method(dom.window.HTMLFormElement.prototype, "submit", function () {
        formularios.push({ url: this.action, token: this.elements.namedItem("token_ws")?.value });
    });
    let checkout = null;
    let fallo = fallaRed;
    const instance = {
        getAllAccounts: () => [cuenta], getActiveAccount: () => cuenta,
        acquireTokenSilent: async () => ({ accessToken: "prueba", expiresOn: new Date(Date.now() + 60000) }),
        addEventCallback: callback => { callbacks.add(callback); return callback; },
        removeEventCallback: callback => callbacks.delete(callback),
    };
    t.mock.method(globalThis, "fetch", async (url, opciones = {}) => {
        const ruta = new URL(url).pathname;
        const metodo = opciones.method || "GET";
        const body = opciones.body ? JSON.parse(opciones.body) : null;
        llamadas.push({ metodo, ruta, body });
        if (ruta === "/auth/perfil") return Response.json({ roles: ["Cliente"] });
        if (ruta === "/productos") return Response.json([]);
        if (ruta === "/carrito") return Response.json(checkout?.estado === "CONFIRMADO" ? [] : productos);
        if (ruta === "/carrito/item/1" && metodo === "PUT") return Response.json(articulo);
        if (ruta === "/carrito/checkouts/pendientes")
            return responderPendientes ? responderPendientes() : Response.json(pendientes);
        if (ruta.endsWith("/webpay/bloqueo") && metodo === "GET")
            return responderBloqueo ? responderBloqueo() : Response.json({ segundosRestantes: 0 });
        if (ruta.endsWith("/webpay/validar") && metodo === "POST") {
            if (responderValidacion) return responderValidacion(body.clave, validaciones);
            if (!validaciones.has(body.clave)) validaciones.set(body.clave, {
                id: body.clave, estado: validaciones.size < 2 ? "AUTORIZADO" : "BLOQUEADO",
                segundosRestantes: validaciones.size < 2 ? 0 : 30,
            });
            if (fallo) { fallo = false; throw new TypeError("Respuesta perdida"); }
            return Response.json({ id: body.clave, estado: "PENDIENTE" });
        }
        if (ruta.includes("/webpay/validar/")) {
            const vista = validaciones.get(ruta.split("/").at(-1));
            return Response.json(consultar ? await consultar(vista) : vista);
        }
        if (ruta.endsWith("/checkout/pendiente")) {
            assert.equal(validaciones.get(body.permiso)?.estado, "AUTORIZADO");
            checkout = { ...compra(60, 70, "ORDEN_PENDIENTE"), checkoutId: body.checkoutId };
            return Response.json(checkout);
        }
        if (ruta.endsWith("/webpay")) {
            assert.equal(validaciones.get(body.permiso)?.estado, "AUTORIZADO");
            checkout = { ...checkout, estado: "PAGO_INCIERTO", resultadoPago: "INCIERTO", intentoId: "creado", referenciaPago: "WEBPAY" };
            return Response.json({ checkout, token: "prueba", url: "https://webpay3gint.transbank.cl/formulario" });
        }
        if (ruta.endsWith("/webpay/sincronizacion")) {
            const seleccionado = pendientes.find(c => ruta.includes(c.checkoutId));
            assert.ok(seleccionado);
            return Response.json({ checkout: { ...seleccionado, resultadoPago: "INCIERTO" } });
        }
        if (ruta.endsWith("/pago/recuperacion")) {
            if (historico === "ERROR") return Response.json({}, { status: 502 });
            checkout = { ...compra(1, 7, "PAGO_APROBADO"), ...operacion, estado: "PAGO_APROBADO", resultadoPago: historico };
            return Response.json(checkout);
        }
        if (ruta.endsWith("/confirmacion")) {
            assert.equal(checkout.estado, "PAGO_APROBADO");
            checkout = { ...checkout, estado: "CONFIRMADO" };
            return Response.json(checkout);
        }
        if (metodo === "GET" && ruta.includes("/checkouts/")) {
            const id = ruta.split("/").at(-1);
            return Response.json(pendientes.find(c => c.checkoutId === id) ?? operacion ?? null);
        }
        throw new Error("Solicitud inesperada " + metodo + " " + ruta);
    });
    const contenedor = document.body.appendChild(document.createElement("div"));
    const raiz = crearRaiz(contenedor);
    let montado = true;
    async function desmontar() {
        if (!montado) return;
        montado = false;
        await act(async () => raiz.unmount());
        contenedor.remove();
    }
    t.after(desmontar);
    await act(async () => raiz.render(
        h(MsalContext.Provider, { value: { instance, accounts: [cuenta], inProgress: InteractionStatus.None } },
            h(AuthContext.Provider, { value: { isAuthenticated: false, isLoading: false } },
                h(MemoryRouter, { initialEntries: [rutaInicial] }, h(App))))));
    const boton = texto => [...contenedor.querySelectorAll("button")].find(n => n.textContent === texto);
    return { contenedor, llamadas, validaciones, formularios, desmontar, boton,
        async pulsar(texto) {
            const elemento = boton(texto);
            assert.ok(elemento, texto);
            await act(async () => elemento.click());
        },
        async avanzar(ms) { await act(async () => t.mock.timers.tick(ms)); },
        async volverDesdeWebpay() {
            await act(async () => {
                window.dispatchEvent(new window.PageTransitionEvent("pagehide", { persisted: true }));
                window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
            });
        },
        async logout() {
            await act(async () => {
                for (const callback of callbacks) callback({ eventType: EventType.LOGOUT_START });
            });
        },
    };
}

test("tres clics separados bloquean sin ordenar ni redirigir y el reintento conserva su clave", async t => {
    const e = await entorno(t, { fallaRed: true, reloj: true });
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300);
    assert.match(e.contenedor.textContent, /Esperando\.\.\./);
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300);
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300);
    assert.match(e.contenedor.textContent, /Compra bloqueada.*30 s/);
    await e.avanzar(6000);
    assert.doesNotMatch(e.contenedor.textContent, /Continuar a Transbank/);
    assert.equal(e.validaciones.size, 3);
    const posts = e.llamadas.filter(x => x.metodo === "POST");
    assert.equal(posts.length, 4);
    assert.equal(posts[0].body.clave, posts[1].body.clave);
    assert.ok(posts.every(x => x.ruta.endsWith("/webpay/validar")));
    assert.equal(localStorage.getItem(clave), null);
    assert.match(e.contenedor.textContent, /Producto de prueba/);
});

test("un clic carga cinco segundos y redirige usando el permiso una sola vez", async t => {
    const e = await entorno(t, { reloj: true });
    assert.equal(e.contenedor.querySelector("img[alt='Webpay Plus']").getAttribute("src"), "/logowebpay-plus.png");
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300); await e.avanzar(4699);
    assert.ok(!e.llamadas.some(x => x.ruta.endsWith("/checkout/pendiente")));
    assert.ok(e.contenedor.querySelector(".carritoIndicadorEspera"));
    await e.avanzar(1);
    await e.avanzar(6000);
    const posts = e.llamadas.filter(x => x.metodo === "POST");
    assert.equal(posts.length, 3);
    assert.equal(posts[1].body.permiso, posts[0].body.clave);
    assert.equal(posts[2].body.permiso, posts[0].body.clave);
    assert.deepEqual(e.formularios, [{ url: "https://webpay3gint.transbank.cl/formulario", token: "prueba" }]);
});

test("tras anular, el tercer intento de recompra bloquea hasta el vencimiento informado por el servidor", async t => {
    const anulada = { ...compra(60, 80, "RECHAZADO"), modalidad: "WEBPAY", referenciaPago: "WEBPAY", resultadoPago: "ANULADO" };
    let hasta;
    const e = await entorno(t, { operacion: anulada, reloj: true,
        responderBloqueo: () => Response.json({ segundosRestantes: hasta
            ? Math.max(0, Math.ceil((hasta - Date.now()) / 1000)) : 0 }),
        responderValidacion(id, validaciones) {
            const numero = validaciones.size + 1;
            if (numero === 3) hasta = Date.now() + 30000;
            validaciones.set(id, { id, estado: numero === 3 ? "BLOQUEADO" : "AUTORIZADO" });
            return Response.json({ id, estado: "PENDIENTE", segundosRestantes: 0 });
        },
        consultar(vista) {
            if (vista.estado !== "BLOQUEADO") return vista;
            const segundosRestantes = Math.max(0, Math.ceil((hasta - Date.now()) / 1000));
            return { ...vista, estado: segundosRestantes ? "BLOQUEADO" : "NO_VIGENTE", segundosRestantes };
        },
    });
    assert.match(e.contenedor.textContent, /Pago anulado/);
    for (let i = 0; i < 3; i++) {
        await e.pulsar("Comprar con Webpay");
        await e.avanzar(300);
    }
    assert.match(e.contenedor.textContent, /Compra bloqueada.*30 s/);
    assert.equal(e.formularios.length, 0);
    assert.equal(JSON.parse(localStorage.getItem(clave)).checkoutId, anulada.checkoutId);
    await e.pulsar("Comprar con Webpay"); // El botón está deshabilitado.
    assert.equal(e.validaciones.size, 3);
    const consultas = e.llamadas.filter(x => x.ruta.includes("/webpay/")).length;
    await e.avanzar(29000);
    assert.match(e.contenedor.textContent, /Quedan 1 s/);
    assert.equal(e.llamadas.filter(x => x.ruta.includes("/webpay/")).length, consultas);
    await e.avanzar(1000);
    assert.doesNotMatch(e.contenedor.textContent, /Compra bloqueada/);
    assert.equal(e.llamadas.filter(x => x.ruta.endsWith("/webpay/bloqueo")).length, 2);
    assert.equal(e.formularios.length, 0);
    await e.pulsar("Comprar con Webpay");
    await e.avanzar(300);
    await e.avanzar(4700);
    const inicios = e.llamadas.filter(x => x.ruta.endsWith("/checkout/pendiente"));
    assert.equal(inicios.length, 1);
    assert.notEqual(inicios[0].body.checkoutId, anulada.checkoutId);
    assert.equal(inicios[0].body.permiso, [...e.validaciones.keys()][3]);
    assert.equal(e.formularios.length, 1);
});

test("al abrir el carrito sin permiso previo recupera el bloqueo y espera confirmación para habilitar la compra", async t => {
    const confirmar = Promise.withResolvers();
    let lecturas = 0;
    const e = await entorno(t, { reloj: true, responderBloqueo: () => ++lecturas === 1
        ? Response.json({ segundosRestantes: 4 }) : confirmar.promise });
    assert.equal(e.boton("Comprar con Webpay").disabled, true);
    assert.match(e.contenedor.textContent, /Quedan 4 s/);
    await e.avanzar(3000);
    assert.match(e.contenedor.textContent, /Quedan 1 s/);
    assert.equal(lecturas, 1);
    await e.avanzar(1000);
    assert.equal(lecturas, 2);
    assert.equal(e.boton("Comprar con Webpay").disabled, true);
    assert.match(e.contenedor.textContent, /Comprobando si puedes comprar/);
    await act(async () => confirmar.resolve(Response.json({ segundosRestantes: 0 })));
    assert.equal(e.boton("Comprar con Webpay").disabled, false);
    assert.equal(e.llamadas.some(x => x.metodo === "POST"), false);
    assert.equal(e.formularios.length, 0);
});

test("un fallo al vencer el bloqueo requiere una consulta, sin reintentar la compra", async t => {
    let lecturas = 0;
    const e = await entorno(t, { reloj: true, responderBloqueo: () => {
        switch (++lecturas) {
            case 1: return Response.json({ segundosRestantes: 2 });
            case 2: return new Response(null, { status: 502 });
            case 3: return Response.json({ segundosRestantes: 1 });
            default: return Response.json({ segundosRestantes: 0 });
        }
    } });
    await e.avanzar(2000);
    assert.match(e.contenedor.textContent, /No pudimos consultar el estado/);
    assert.equal(e.boton("Comprar con Webpay").disabled, true);
    await e.avanzar(5000);
    assert.equal(lecturas, 2);
    await e.pulsar("Comprobar bloqueo");
    assert.match(e.contenedor.textContent, /Quedan 1 s/);
    await e.avanzar(1000);
    assert.equal(e.boton("Comprar con Webpay").disabled, false);
    assert.equal(e.llamadas.some(x => x.metodo === "POST"), false);
});

test("al volver a una página del carrito en caché consulta el bloqueo vigente sin recuperar permisos", async t => {
    let segundosRestantes = 0;
    const e = await entorno(t, { reloj: true, responderBloqueo: () => Response.json({ segundosRestantes }) });
    await e.pulsar("Comprar con Webpay");
    await e.avanzar(300);
    segundosRestantes = 12;
    await e.volverDesdeWebpay();
    assert.match(e.contenedor.textContent, /Quedan 12 s/);
    await e.avanzar(5000);
    assert.match(e.contenedor.textContent, /Quedan 7 s/);
    assert.equal(e.llamadas.filter(x => x.metodo === "POST").length, 1);
    assert.equal(e.formularios.length, 0);
});

test("un POST durante un bloqueo vigente muestra el tiempo recibido y no reintenta", async t => {
    const e = await entorno(t, { reloj: true,
        responderValidacion(id, validaciones) {
            const vista = { id, estado: "BLOQUEADO", segundosRestantes: 11 };
            validaciones.set(id, vista);
            return Response.json(vista);
        },
    });
    await e.pulsar("Comprar con Webpay");
    assert.match(e.contenedor.textContent, /Compra bloqueada.*11 s/);
    await e.avanzar(6000);
    assert.equal(e.llamadas.filter(x => x.metodo === "POST").length, 1);
    assert.equal(e.formularios.length, 0);
});

test("un 502 verdadero conserva el mensaje de error y nunca autoriza la compra", async t => {
    const e = await entorno(t, { reloj: true, responderValidacion: () => new Response(null, { status: 502 }) });
    await e.pulsar("Comprar con Webpay");
    await e.avanzar(6000);
    assert.match(e.contenedor.textContent, /No pudimos verificar el intento/);
    assert.equal(e.formularios.length, 0);
    const posts = e.llamadas.filter(x => x.metodo === "POST");
    assert.equal(posts.length, 2);
    assert.equal(posts[0].body.clave, posts[1].body.clave);
});

test("dos clics reinician la espera y únicamente usan el permiso más reciente", async t => {
    const e = await entorno(t, { reloj: true });
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300); await e.avanzar(1700);
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300); await e.avanzar(4699);
    assert.equal(e.formularios.length, 0);
    assert.ok(!e.llamadas.some(x => x.ruta.endsWith("/checkout/pendiente")));
    await e.avanzar(1);
    const posts = e.llamadas.filter(x => x.metodo === "POST");
    assert.equal(posts.length, 4);
    assert.notEqual(posts[1].body.clave, posts[0].body.clave);
    assert.equal(posts[2].body.permiso, posts[1].body.clave);
    assert.equal(posts[3].body.permiso, posts[1].body.clave);
    assert.equal(e.formularios.length, 1);
});

test("una respuesta tardía de otro clic no autoriza y el último pendiente espera su decisión", async t => {
    const primera = Promise.withResolvers();
    const ultima = Promise.withResolvers();
    let idPrimera;
    const e = await entorno(t, { reloj: true, consultar: vista => {
        idPrimera ??= vista.id;
        return vista.id === idPrimera ? primera.promise.then(() => vista) : ultima.promise.then(() => vista);
    } });
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300);
    await e.pulsar("Comprar con Webpay"); await e.avanzar(300);
    await act(async () => primera.resolve());
    await e.avanzar(5000);
    assert.ok(!e.llamadas.some(x => x.ruta.endsWith("/checkout/pendiente")));
    await act(async () => ultima.resolve());
    await e.avanzar(0);
    assert.equal(e.formularios.length, 1);
    assert.equal(e.llamadas.find(x => x.ruta.endsWith("/checkout/pendiente")).body.permiso, [...e.validaciones.keys()][1]);
});

for (const motivo of ["edición", "salida", "logout", "error", "vencimiento"]) {
    test("la espera no inicia la compra ante " + motivo, async t => {
        let cancelar = false;
        const e = await entorno(t, { reloj: true, consultar: vista => {
            if (cancelar && motivo === "error") throw new TypeError("red");
            if (cancelar && motivo === "vencimiento") return { ...vista, estado: "NO_VIGENTE" };
            return vista;
        } });
        await e.pulsar("Comprar con Webpay"); await e.avanzar(300);
        if (motivo === "edición") await e.pulsar("+");
        if (motivo === "salida") await e.desmontar();
        if (motivo === "logout") await e.logout();
        cancelar = true;
        await e.avanzar(7000);
        assert.equal(e.formularios.length, 0);
        assert.ok(!e.llamadas.some(x => x.ruta.endsWith("/checkout/pendiente")));
    });
}

for (const [nombre, pendientes, esperado, operacion] of [
    ["A desde incógnito", [...borradores, pagoA], pagoA],
    ["A con un borrador local", [...borradores, pagoA], pagoA, { ...borradores[1], modalidad: "WEBPAY" }],
    ["B desde incógnito", [pagoB], pagoB],
]) {
    test("Cuenta " + nombre + " recupera sin consumir la cuota antifraude", async t => {
        const e = await entorno(t, { pendientes, operacion, productos: esperado === pagoB ? [] : [articulo] });
        await e.pulsar("Retomar compra");
        assert.deepEqual(e.llamadas.filter(x => x.metodo === "POST").map(x => x.ruta),
            ["/carrito/checkouts/" + esperado.checkoutId + "/webpay/sincronizacion"]);
        assert.match(e.contenedor.textContent, /aún no está confirmado/);
        assert.equal(JSON.parse(localStorage.getItem(clave)).checkoutId, esperado.checkoutId);
    });
}

test("varios pagos sin resolver conservan el carrito y no eligen uno", async t => {
    const e = await entorno(t, { pendientes: [pagoA, pagoB] });
    assert.match(e.contenedor.textContent, /varias compras con pagos sin resolver/);
    assert.match(e.contenedor.textContent, /Producto de prueba/);
    assert.equal(localStorage.getItem(clave), null);
    assert.ok(!e.llamadas.some(x => x.metodo === "POST"));
});

test("si falla la búsqueda inicial, conserva el carrito y permite recuperar la orden 64 sin crear un intento", async t => {
    const pendiente = pagoA;
    let consultadas = 0;
    const e = await entorno(t, { pendientes: [pendiente], responderPendientes: () => ++consultadas === 1
        ? Response.json({ detail: "No se pudieron consultar las compras pendientes." }, { status: 503 })
        : Response.json([...borradores, pendiente]) });
    assert.match(e.contenedor.textContent, /No se pudieron consultar las compras/);
    assert.match(e.contenedor.textContent, /Producto de prueba/);
    assert.equal(e.boton("Comprar con Webpay"), undefined);
    assert.equal(localStorage.getItem(clave), null);
    await e.pulsar("Consultar compras pendientes");
    await e.pulsar("Retomar compra");
    assert.deepEqual(e.llamadas.filter(x => x.metodo === "POST").map(x => x.ruta),
        ["/carrito/checkouts/" + pendiente.checkoutId + "/webpay/sincronizacion"]);
    assert.equal(e.formularios.length, 0);
});

test("el 409 de validar recupera el pago iniciado en otra pestaña sin volver a validar", async t => {
    let pendiente = false;
    const op = { ...pagoB, estado: "ORDEN_PENDIENTE" };
    const e = await entorno(t, { pendientes: [op], responderPendientes: () => Response.json(pendiente ? [op] : []),
        responderValidacion: () => {
            pendiente = true;
            return Response.json({ detail: "Retoma primero la compra con pago pendiente." }, { status: 409 });
        } });
    await e.pulsar("Comprar con Webpay");
    assert.equal(e.boton("Comprar con Webpay"), undefined);
    assert.ok(e.boton("Retomar compra"));
    assert.equal(e.llamadas.filter(x => x.metodo === "POST").length, 1);
    await e.pulsar("Retomar compra");
    assert.deepEqual(e.llamadas.filter(x => x.metodo === "POST").map(x => x.ruta),
        ["/carrito/checkouts/webpay/validar", "/carrito/checkouts/" + op.checkoutId + "/webpay/sincronizacion"]);
    assert.equal(e.formularios.length, 0);
});

test("un retorno repetido de una anulación conserva su resultado y no manda otro pago", async t => {
    const anulada = { ...pagoA, estado: "RECHAZADO", modalidad: "WEBPAY", resultadoPago: "ANULADO" };
    const e = await entorno(t, { operacion: anulada, rutaInicial: "/pago/resultado" });
    assert.match(e.contenedor.textContent, /Pago anulado/);
    assert.equal(e.llamadas.some(x => x.metodo === "POST"), false);
    assert.equal(e.formularios.length, 0);
});

for (const historico of ["APROBADO", "ERROR"]) {
    test("la recuperación simulada histórica no inicia Webpay: " + historico, async t => {
        const operacion = { checkoutId: pagoA.checkoutId, modalidad: "SIMULADO",
            referenciaPago: "SIM_APROBADA_01", estado: "PAGO_INCIERTO" };
        const e = await entorno(t, { operacion, historico });
        await e.pulsar("Retomar compra");
        assert.ok(!e.llamadas.some(x => x.metodo === "POST" &&
            (x.ruta.includes("/webpay") || x.ruta.endsWith("/checkout/pendiente"))));
        if (historico === "APROBADO") assert.equal(localStorage.getItem(clave), null);
        else assert.equal(JSON.parse(localStorage.getItem(clave)).modalidad, "SIMULADO");
    });
}
