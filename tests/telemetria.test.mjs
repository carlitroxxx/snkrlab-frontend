import test from "node:test";
import assert from "node:assert/strict";
import { crearMetricas, recibir, conectarTelemetria } from "../src/features/analitica/telemetria.js";

function evento(offset, incremento, productoId = 1, particion = 0) {
    const topico = incremento === 1 ? "snkrlab-navegacion" : "snkrlab-carrito-eventos";
    return { eventoId: `${topico}:${particion}:${offset}`, incremento, productoId, fecha: "2026-11-27T12:00:00Z" };
}
test("ponderaciones cuentan eventos, deduplican y mantienen ranking", () => {
    const m = crearMetricas();
    recibir(m, JSON.stringify([evento(1, 1), evento(2, 3), evento(3, -1), evento(4, 1, 2), evento(5, 1)]));
    recibir(m, JSON.stringify([evento(1, 1), evento(2, 3)]));
    assert.equal(m.visitas, 3); assert.equal(m.agregados, 1);
    assert.deepEqual([...m.ranking], [[1, 2], [2, 1]]);
    assert.equal(crearMetricas().visitas, 0);
});

test("clasifica los tres tipos y conserva íntegros el tópico, la partición y el offset", () => {
    const metricas = crearMetricas();
    const offset = "9007199254740993";
    const visto = evento(offset, 1, 42, 4);
    const agregado = evento(offset, 3, 42, 4);
    const eliminado = evento(offset, -1, 42, 5);
    const recepcion = 123456789;

    assert.equal(recibir(metricas, JSON.stringify([visto, agregado, eliminado, agregado]), recepcion), true);
    assert.deepEqual(metricas.kafka.contadores, { "snkrlab-navegacion": 1, "snkrlab-carrito-eventos": 2 });
    assert.deepEqual(metricas.kafka.recientes.map(({ topico, tipo, particion, offset }) =>
        [topico, tipo, particion, offset]), [
        ["snkrlab-carrito-eventos", "PRODUCTO_ELIMINADO_CARRITO", "5", offset],
        ["snkrlab-carrito-eventos", "PRODUCTO_AGREGADO_CARRITO", "4", offset],
        ["snkrlab-navegacion", "PRODUCTO_VISTO", "4", offset],
    ]);
    assert.equal(recibir(metricas, JSON.stringify([visto, eliminado]), recepcion + 1), false);
    assert.equal(metricas.ultima, recepcion);
    assert.equal(metricas.visitas, 1);
    assert.equal(metricas.agregados, 1);
    assert.deepEqual([...metricas.ranking], [[42, 1]]);
});

test("ignora mensajes inválidos sin contaminar las métricas", () => {
    const metricas = crearMetricas();
    const invalido = [
        null,
        evento(1, 7),
        evento(2, 1, -2),
        { ...evento(3, 1), fecha: "incorrecta" },
        { ...evento(4, 3), incremento: "3" },
        { ...evento(5, 1), incremento: 3 },
        { ...evento(6, 3), incremento: 1 },
        { ...evento(7, 1), eventoId: "otro-topico:0:7" },
        { ...evento(8, 1), eventoId: "snkrlab-navegacion:-1:8" },
        { ...evento(9, 1), eventoId: "snkrlab-navegacion:0:9.5" },
        { ...evento(10, 1), eventoId: "snkrlab-navegacion:0" },
    ];
    for (const texto of ["{", "null", "{}", JSON.stringify(invalido)]) {
        assert.equal(recibir(metricas, texto), false);
    }
    assert.deepEqual(metricas, crearMetricas());
});
const flush = () => new Promise(resolve => setImmediate(resolve));
function entorno() {
    const sockets = [], estados = [], tareas = new Map(); let seq = 0;
    class Socket {
        constructor(url) { this.url = url; sockets.push(this); }
        close() { this.cerrado = true; }
    }
    return { sockets, estados, tareas, Socket, estado: e => estados.push(e),
        programar: (fn, ms) => { tareas.set(++seq, { fn, ms }); return seq; },
        cancelar: id => tareas.delete(id), ahora: () => 100000,
        token: async () => ({ accessToken: "solo-prueba", expiresOn: new Date(400000) }),
        mensaje: () => {}, url: "wss://example.test/production" };
}
test("sin configuración o URL insegura no abre socket", () => {
    for (const url of ["", "http://example.test", "wss://example.test/?token=x"]) {
        const e = entorno(); conectarTelemetria({ ...e, url })();
        assert.equal(e.sockets.length, 0);
    }
});
test("autentica, reconecta y renueva token; detener cierra socket y timers", async () => {
    const e = entorno(); let tokens = 0;
    const detener = conectarTelemetria({ ...e, token: async () => { tokens++; return e.token(); } });
    await flush();
    assert.equal(new URL(e.sockets[0].url).searchParams.get("access_token"), "solo-prueba");
    e.sockets[0].onopen();
    assert.equal(e.estados.at(-1), "Conectada");
    [...e.tareas.values()].find(t => t.ms === 240000).fn();
    await flush(); assert.equal(tokens, 2); assert.ok(e.sockets[0].cerrado);
    e.sockets[1].onclose();
    assert.equal(e.estados.at(-1), "Interrumpida: reintentando");
    [...e.tareas.values()].find(t => t.ms === 1000).fn();
    await flush(); assert.equal(tokens, 3);
    detener(); assert.ok(e.sockets.at(-1).cerrado);
});
test("no conecta después de desmontar mientras espera el token", async () => {
    const e = entorno(); let resolver;
    const detener = conectarTelemetria({ ...e, token: () => new Promise(r => { resolver = r; }) });
    detener(); resolver(await e.token()); await flush();
    assert.equal(e.sockets.length, 0);
});
test("interacción Azure requerida no inicia reintentos infinitos", async () => {
    const e = entorno();
    conectarTelemetria({ ...e, token: async () => { throw { errorCode: "interaction_required" }; } });
    await flush(); assert.equal(e.sockets.length, 0); assert.equal(e.tareas.size, 0);
    assert.match(e.estados.at(-1), /iniciar sesión/);
});
