import assert from "node:assert/strict";
import { test } from "node:test";
import { formatearFechaOrden, formatearFechaReporte, instanteUtc } from "../src/fechaChile.js";

test("la orden 93 se muestra en hora chilena de verano desde el UTC sin offset de MySQL", () => {
    const iso = "2026-12-17T03:38:01.298405";
    assert.equal(instanteUtc(iso).toISOString(), "2026-12-17T03:38:01.298Z");
    assert.match(formatearFechaOrden(instanteUtc(iso)), /17 de diciembre de 2026.*00:38/);
    assert.equal(formatearFechaReporte(iso), "17/12/2026 00:38");
    assert.equal(formatearFechaReporte("2026-12-17T00:38:01.298405-03:00"), formatearFechaReporte(iso));
});

test("en invierno una venta puede pertenecer al día anterior y la fecha civil conserva su día", () => {
    assert.equal(formatearFechaReporte("2026-07-15T03:38:01Z"), "14/07/2026 23:38");
    assert.match(formatearFechaOrden(instanteUtc("2026-07-15T03:38:01Z")), /14 de julio de 2026.*23:38/);
    assert.equal(formatearFechaReporte("2026-07-15"), "15/07/2026");
    assert.equal(instanteUtc("invalida"), null);
    assert.equal(formatearFechaReporte(null), "—");
});
