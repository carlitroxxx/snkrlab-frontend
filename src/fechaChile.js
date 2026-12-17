const zona = "America/Santiago";
const fechaSinHora = /^(\d{4})-(\d{2})-(\d{2})$/;
const horaSinZona = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
const fechaOrden = new Intl.DateTimeFormat("es-CL", {
    timeZone: zona, day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const fechaVenta = new Intl.DateTimeFormat("es-CL", {
    timeZone: zona, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function instanteUtc(valor) {
    if (typeof valor !== "string" || !valor.includes("T")) return null;
    // Las API de órdenes y ventas también entregan LocalDateTime con semántica UTC.
    const iso = valor.replace(/(\.\d{3})\d+/, "$1");
    const instante = new Date(horaSinZona.test(iso) ? iso + "Z" : iso);
    return Number.isNaN(instante.getTime()) ? null : instante;
}

export function formatearFechaOrden(instante) {
    return instante ? fechaOrden.format(instante) : "Fecha no disponible";
}

export function formatearFechaReporte(valor) {
    const diaCivil = typeof valor === "string" && valor.match(fechaSinHora);
    if (diaCivil) return `${diaCivil[3]}/${diaCivil[2]}/${diaCivil[1]}`;
    const instante = instanteUtc(valor);
    if (!instante) return "—";
    const partes = Object.fromEntries(fechaVenta.formatToParts(instante).map(({ type, value }) => [type, value]));
    return `${partes.day}/${partes.month}/${partes.year} ${partes.hour}:${partes.minute}`;
}
