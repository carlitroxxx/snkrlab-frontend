export function leerOperacion(texto) {
    if (!texto) return null;
    const datos = JSON.parse(texto);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(datos.checkoutId || ""))
        throw new Error("Checkout guardado inválido.");
    const modalidad = datos.modalidad || "SIMULADO";
    if (!["WEBPAY", "SIMULADO"].includes(modalidad) ||
        (modalidad === "SIMULADO" && !["SIM_APROBADA_01", "SIM_RECHAZADA_01"].includes(datos.referenciaPago)))
        throw new Error("Modalidad guardada inválida.");
    if (datos.tarjetaId != null && !["SIM_TARJETA_01", "SIM_TARJETA_02", "SIM_TARJETA_03"].includes(datos.tarjetaId))
        throw new Error("Tarjeta simulada inválida.");
    return { checkoutId: datos.checkoutId, modalidad, estado: datos.estado,
        referenciaPago: modalidad === "WEBPAY" ? "WEBPAY" : datos.referenciaPago,
        tarjetaId: modalidad === "SIMULADO" ? datos.tarjetaId : null,
        resultadoPago: datos.resultadoPago, enviadoWebpay: Boolean(datos.enviadoWebpay) };
}

export function validarFormularioWebpay(url, token) {
    const destino = new URL(url);
    if (destino.protocol !== "https:" || destino.hostname !== "webpay3gint.transbank.cl" ||
        destino.username || destino.password || destino.port ||
        typeof token !== "string" || !token || token.length > 128)
        throw new Error("No se recibió un formulario válido de Transbank integración.");
    return destino.href;
}

export function enviarFormularioWebpay(url, token) {
    const destino = validarFormularioWebpay(url, token);
    const form = document.createElement("form");
    form.method = "POST"; form.action = destino;
    const input = document.createElement("input");
    input.type = "hidden"; input.name = "token_ws"; input.value = token;
    form.appendChild(input); document.body.appendChild(form);
    try { form.submit(); } finally { form.remove(); }
}

export function mensajePago(checkout) {
    if (checkout.resultadoPago === "SIMULACION_RETIRADA") return "La operación anterior terminó sin iniciar un pago. Puedes realizar una nueva compra con Webpay Plus.";
    if (checkout.resultadoPago === "PRODUCTO_INACTIVO") return "Hay productos que ya no están disponibles. Retíralos del carrito para continuar.";
    if (checkout.estado === "CONFIRMADO") return "Compra confirmada.";
    if (checkout.estado === "PAGO_APROBADO") return "Pago aprobado. Falta confirmar la compra; retoma esta operación.";
    if (checkout.resultadoPago === "ANULADO") return "Pago anulado. Tu carrito se conserva.";
    if (checkout.resultadoPago === "BLOQUEADO_FRAUDE") return "La protección antifraude bloqueó la operación anterior. Tu carrito se conserva.";
    if (checkout.estado === "RECHAZADO") return "Pago rechazado. Tu carrito se conserva.";
    if (checkout.resultadoPago === "PENDIENTE") return "Pago pendiente en Webpay. Consulta nuevamente el resultado antes de iniciar otra compra.";
    return "El resultado del pago aún no está confirmado. Conservamos la compra para recuperarla; no realices otro pago.";
}

export async function confirmarSiAprobado(checkout, confirmar) {
    return checkout.estado === "PAGO_APROBADO" ? await confirmar() : checkout;
}
export async function recuperarCompraConfirmada(checkout, cargarCarrito, storage, clave) {
    if (checkout?.estado !== "CONFIRMADO") return null;
    const items = await cargarCarrito();
    if (!Array.isArray(items)) throw new Error("Compra confirmada; falta actualizar el carrito. Reintenta.");
    const activa = leerOperacion(storage.getItem(clave));
    const liberado = activa?.checkoutId === checkout.checkoutId;
    if (liberado) storage.removeItem(clave);
    return { items, liberado };
}
export async function liberarRechazado(actual, consultar, storage, clave) {
    const confirmado = await consultar();
    if (confirmado?.checkoutId !== actual.checkoutId || confirmado.estado !== "RECHAZADO" ||
        !["RECHAZADO", "ANULADO", "BLOQUEADO_FRAUDE", "PRODUCTO_INACTIVO", "SIMULACION_RETIRADA"].includes(confirmado.resultadoPago))
        throw new Error("La compra anterior no tiene un rechazo o anulación definitivo.");
    if (leerOperacion(storage.getItem(clave))?.checkoutId !== actual.checkoutId)
        throw new Error("La compra activa cambió. Recupera el carrito.");
    storage.removeItem(clave);
}

export async function recuperarReferencia(actual, consultar, pendientes, storage, clave) {
    try {
        const checkout = await consultar(actual.checkoutId);
        if (checkout?.checkoutId !== actual.checkoutId) throw new Error("Checkout incompatible.");
        return checkout;
    }
    catch (error) {
        if (error.status !== 404) throw error;
        const otras = await pendientes();
        if (!Array.isArray(otras)) throw new Error("No se pudieron verificar las compras pendientes.");
        if (leerOperacion(storage.getItem(clave))?.checkoutId !== actual.checkoutId)
            throw new Error("La compra activa cambió. Recarga el carrito.");
        if (otras.length > 1) throw new Error("Hay varias compras pendientes. No se iniciará otro pago.");
        if (otras.length === 0) { storage.removeItem(clave); return null; }
        const c = otras[0];
        if (!["INICIADO", "ORDEN_PENDIENTE", "PAGO_INCIERTO", "PAGO_APROBADO"].includes(c?.estado))
            throw new Error("Compra pendiente incompatible.");
        const nueva = operacionDelCheckout(c);
        storage.setItem(clave, JSON.stringify(nueva));
        return c;
    }
}

export function operacionDelCheckout(checkout) {
    return leerOperacion(JSON.stringify({ ...checkout,
        modalidad: checkout.referenciaPago && checkout.referenciaPago !== "WEBPAY" ? "SIMULADO" : "WEBPAY",
        enviadoWebpay: Boolean(checkout.intentoId) }));
}

export function esPagoPendiente(compra) {
    return ["PAGO_INCIERTO", "PAGO_APROBADO"].includes(compra?.estado) ||
        (["INICIADO", "ORDEN_PENDIENTE"].includes(compra?.estado) &&
            Boolean(compra.intentoId || compra.enviadoWebpay));
}

export async function seleccionarCompra(actual, consultar, pendientes, storage, clave) {
    const lista = await pendientes();
    if (!Array.isArray(lista)) throw new Error("No se pudieron verificar las compras pendientes.");
    const pagos = lista.filter(esPagoPendiente);
    if (pagos.length > 1)
        throw new Error("Hay varias compras con pagos sin resolver. No se iniciará otro pago.");
    const elegido = pagos[0] ?? (!actual ? lista[0] : null);
    if (elegido) {
        const vigente = leerOperacion(storage.getItem(clave))?.checkoutId;
        if (vigente !== actual?.checkoutId && vigente !== elegido.checkoutId)
            throw new Error("La compra activa cambió. Recarga el carrito.");
        storage.setItem(clave, JSON.stringify(operacionDelCheckout(elegido)));
        return elegido;
    }
    return actual ? recuperarReferencia(actual, consultar, async () => lista, storage, clave) : null;
}
