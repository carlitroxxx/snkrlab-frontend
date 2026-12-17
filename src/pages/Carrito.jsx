import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useSesion } from "../features/auth/useSesion";
import { Link, useNavigate } from "react-router-dom";
import {
    obtenerMiCarrito,
    actualizarCantidad,
    eliminarItem,
    iniciarCheckout, recuperarPagoHistorico, confirmarCheckout, iniciarWebpay, sincronizarWebpay, consultarCheckout,
} from "../features/carrito/carritoApi";
import { Layout } from "../components/Layout";
import { Precio } from "../components/Precio";
import { Boton } from "../components/Boton";
import { loginRequest } from "../features/auth/AuthConfig";
import { leerOperacion, enviarFormularioWebpay, validarFormularioWebpay, mensajePago, confirmarSiAprobado, recuperarCompraConfirmada, liberarRechazado } from "../features/carrito/webpay";
import { enviarComprobante } from "../features/ordenes/ordenesApi";
import { ImagenCatalogo, useImagenesCatalogo } from "../features/productos/ImagenCatalogo";
import { consultarPendientes } from "../features/carrito/carritoApi";
import { seleccionarCompra, operacionDelCheckout, esPagoPendiente } from "../features/carrito/webpay";
import { useValidacionPago } from "../features/carrito/useValidacionPago";

export function Carrito({ resultadoWebpay = false }) {
    const { cuenta, cargandoSesion } = useSesion();
    if (cargandoSesion) return <Layout><p>Cargando sesión...</p></Layout>;
    return <CarritoUsuario key={cuenta?.homeAccountId || "visitante"} resultadoWebpay={resultadoWebpay} />;
}

const TARJETAS = ["SIM_TARJETA_01", "SIM_TARJETA_02", "SIM_TARJETA_03"];
function CarritoUsuario({ resultadoWebpay }) {
    const imagenes = useImagenesCatalogo();
    const navigate = useNavigate();
    const {
        instance,
        accounts,
        isAuthenticated,
    } = useSesion();
    const claveCheckout = "snkrlab:checkout:" + accounts[0]?.homeAccountId;
    const ocupado = useRef(false);
    const vigente = useRef(true);
    useEffect(() => {
        vigente.current = true;
        return () => { vigente.current = false; };
    }, []);
    const [inicial] = useState(() => {
        try { return { datos: leerOperacion(localStorage.getItem(claveCheckout)), error: null }; }
        catch { return { datos: null, error: "No se pudo recuperar el checkout guardado. No se iniciará otra compra." }; }
    });
    const [operacion, setOperacion] = useState(inicial.datos);
    const [error, setError] = useState(null);
    const [consultaPendientes, setConsultaPendientes] = useState(0);
    const [verificacion, setVerificacion] = useState(() => inicial.error
        ? { estado: "ERROR", mensaje: inicial.error } : { estado: "CONSULTANDO" });
    const { estado: validacion, bloqueo, comprobarBloqueo, validar, limpiar } = useValidacionPago(instance, accounts[0],
        (permiso, sigueVigente) => manejarCheckout(permiso, sigueVigente), () => revisarPendientes());
    const revisarPendientes = useCallback(() => {
        limpiar();
        setError(null);
        setVerificacion({ estado: "CONSULTANDO" });
        setConsultaPendientes(valor => valor + 1);
    }, [limpiar]);
    const retornoProcesado = useRef(false);
    const [persistenciaLista, setPersistenciaLista] = useState(!inicial.error);

    const [items, setItems] = useState([]);
    const [cargando, setCargando] = useState(true);
    const [confirmando, setConfirmando] = useState(false);
    const [resultadoCompra, setResultadoCompra] = useState(null);
    const [correo, setCorreo] = useState("");
    const [enviandoCorreo, setEnviandoCorreo] = useState(false);
    const [mensajeCorreo, setMensajeCorreo] = useState("");
    const [errorCorreo, setErrorCorreo] = useState("");

    const cargarCarrito = async () => {
        setCargando(true);
        setError(null);
        try {
            const data = await obtenerMiCarrito(instance, accounts[0]);
            setItems(data || []);
        } catch (err) {
            setError(err.message);
        } finally {
            setCargando(false);
        }
    };

    useEffect(() => {
        let activo = true;
        if (isAuthenticated) {
            (async () => {
                if (!resultadoWebpay || consultaPendientes > 0) {
                    try {
                        const checkout = await seleccionarCompra(leerOperacion(localStorage.getItem(claveCheckout)),
                            id => consultarCheckout(instance, accounts[0], id),
                            () => consultarPendientes(instance, accounts[0]), localStorage, claveCheckout);
                        if (!activo) return;
                        setOperacion(leerOperacion(localStorage.getItem(claveCheckout)));
                        setPersistenciaLista(true);
                        setVerificacion({ estado: "LISTA" });
                        const recuperada = await recuperarCompraConfirmada(checkout,
                            () => obtenerMiCarrito(instance, accounts[0]), localStorage, claveCheckout);
                        if (recuperada) {
                            if (activo && recuperada.liberado) setOperacion(null);
                            return recuperada.items;
                        }
                    } catch (err) {
                        if (activo) setVerificacion({ estado: "ERROR", mensaje: err.message });
                    }
                }
                return obtenerMiCarrito(instance, accounts[0]);
            })()
                .then(data => { if (activo) setItems(data || []); })
                .catch(async err => {
                    if (activo) setError(err.message);
                    try {
                        const data = await obtenerMiCarrito(instance, accounts[0]);
                        if (activo) setItems(data || []);
                    } catch { /* Conservar el mensaje de recuperación. */ }
                })
                .finally(() => { if (activo) setCargando(false); });
        }
        return () => { activo = false; };
    }, [isAuthenticated, instance, accounts, resultadoWebpay, consultaPendientes, claveCheckout]);
    const editarCarrito = async (editar) => {
        if (ocupado.current || !persistenciaLista || verificacion.estado !== "LISTA") return;
        limpiar();
        ocupado.current = true;
        setConfirmando(true);
        try {
            const actual = leerOperacion(localStorage.getItem(claveCheckout));
            if (actual) {
                await liberarRechazado(actual, () => consultarCheckout(instance, accounts[0], actual.checkoutId),
                    localStorage, claveCheckout);
                setOperacion(null);
            }
            await editar();
            await cargarCarrito();
        } catch (err) {
            setError(err.message);
        } finally {
            ocupado.current = false;
            setConfirmando(false);
        }
    };
    const manejarCambioCantidad = (itemId, cantidad) => {
        if (cantidad < 1) return;
        return editarCarrito(() => actualizarCantidad(instance, accounts[0], itemId, cantidad));
    };
    const manejarEliminar = (itemId) =>
        editarCarrito(() => eliminarItem(instance, accounts[0], itemId));
    useEffect(() => {
        const actualizar = (event) => {
            if (event.key === claveCheckout) revisarPendientes();
        };
        window.addEventListener("storage", actualizar);
        return () => window.removeEventListener("storage", actualizar);
    }, [claveCheckout, revisarPendientes]);
    useEffect(() => {
        const restaurar = (event) => {
            if (event.persisted) {
                ocupado.current = false;
                setConfirmando(false);
                revisarPendientes();
            }
        };
        window.addEventListener("pageshow", restaurar);
        return () => window.removeEventListener("pageshow", restaurar);
    }, [revisarPendientes]);
    const guardarOperacion = (datos) => {
        localStorage.setItem(claveCheckout, JSON.stringify(datos));
        if (vigente.current) setOperacion(datos);
    };

    const manejarCheckout = async (permiso = null, sigueVigente = () => true) => {
        if (ocupado.current || !persistenciaLista || !accounts[0] || !sigueVigente()) return;
        ocupado.current = true;
        setConfirmando(true);
        setError(null);
        let redirigiendo = false;
        let comprobada = false;
        let actual = operacion;
        try {
            actual = leerOperacion(localStorage.getItem(claveCheckout));
            const anterior = actual?.checkoutId;
            let existente = await seleccionarCompra(actual, id => consultarCheckout(instance, accounts[0], id),
                () => consultarPendientes(instance, accounts[0]), localStorage, claveCheckout);
            if (!vigente.current || !sigueVigente()) return;
            actual = leerOperacion(localStorage.getItem(claveCheckout));
            setOperacion(actual);
            comprobada = true;
            if (resultadoWebpay) setVerificacion({ estado: "LISTA" });
            if (resultadoWebpay && actual && actual.checkoutId !== anterior)
                throw new Error("El retorno corresponde a otra compra. Revisa la compra pendiente desde el carrito.");
            if (actual?.estado === "RECHAZADO" && permiso) {
                await liberarRechazado(actual, () => consultarCheckout(instance, accounts[0], actual.checkoutId),
                    localStorage, claveCheckout);
                if (!vigente.current || !sigueVigente()) return;
                actual = null;
                existente = null;
                setOperacion(null);
            }
            // Persistir antes de enviar: un fallo de red nunca genera otro UUID.
            if (!actual && resultadoWebpay && !permiso) throw new Error("No hay una compra guardada para esta cuenta. Revisa Mis órdenes o vuelve con la cuenta que inició el pago.");
            const recuperar = actual?.modalidad === "SIMULADO" ||
                esPagoPendiente(existente) || existente?.estado === "CONFIRMADO" ||
                (existente?.estado === "RECHAZADO" && Boolean(existente.intentoId));
            if (!recuperar && !permiso) throw new Error("Valida la compra antes de continuar a Transbank.");
            if (!actual) {
                actual = {
                    checkoutId: crypto.randomUUID(),
                    modalidad: "WEBPAY",
                    referenciaPago: "WEBPAY",
                    tarjetaId: null,
                    estado: "INICIADO",
                };
                guardarOperacion(actual);
            }
            if (resultadoWebpay && !permiso && actual.modalidad !== "WEBPAY") throw new Error("La compra guardada es simulada. Retómala desde el carrito.");
            const aceptar = (respuesta) => {
                if (!respuesta || respuesta.checkoutId !== actual.checkoutId
                    || !["INICIADO", "ORDEN_PENDIENTE", "PAGO_INCIERTO",
                        "PAGO_APROBADO", "RECHAZADO", "CONFIRMADO"].includes(respuesta.estado))
                    throw new Error("No se recibió un estado válido. Reintenta la misma operación.");
                if (respuesta.tarjetaId != null && (!TARJETAS.includes(respuesta.tarjetaId)
                    || (actual.tarjetaId != null && actual.tarjetaId !== respuesta.tarjetaId)))
                    throw new Error("La tarjeta del checkout no coincide. Revisa la operación.");
                if (respuesta.referenciaPago && respuesta.referenciaPago !== actual.referenciaPago) throw new Error("La modalidad del checkout no coincide.");
                actual = { ...actual, estado: respuesta.estado, resultadoPago: respuesta.resultadoPago,
                    tarjetaId: respuesta.tarjetaId ?? actual.tarjetaId };
                guardarOperacion(actual);
                return respuesta;
            };
            const respuestaInicial = actual.modalidad === "WEBPAY"
                ? (recuperar ? existente : await iniciarCheckout(instance, accounts[0], actual.checkoutId, permiso))
                : await recuperarPagoHistorico(instance, accounts[0], actual.checkoutId);
            if (respuestaInicial?.checkoutId !== actual.checkoutId &&
                ["PAGO_INCIERTO", "PAGO_APROBADO"].includes(respuestaInicial?.estado)) {
                guardarOperacion(operacionDelCheckout(respuestaInicial));
                actual = leerOperacion(localStorage.getItem(claveCheckout));
            }
            let checkout = aceptar(respuestaInicial);
            if (!vigente.current || !sigueVigente()) return;
            if (actual.modalidad === "WEBPAY") {
                if (["ORDEN_PENDIENTE", "PAGO_INCIERTO"].includes(checkout.estado)) {
                    let respuesta;
                    if (checkout.intentoId || actual.enviadoWebpay || checkout.estado === "PAGO_INCIERTO") {
                        respuesta = await sincronizarWebpay(instance, accounts[0], actual.checkoutId);
                    } else {
                        respuesta = await iniciarWebpay(instance, accounts[0], actual.checkoutId, permiso);
                    }
                    if (!vigente.current || !sigueVigente()) return;
                    checkout = aceptar(respuesta?.checkout);
                    if (!recuperar && permiso && respuesta.token && respuesta.url && checkout.estado === "PAGO_INCIERTO") {
                        validarFormularioWebpay(respuesta.url, respuesta.token);
                        guardarOperacion({ ...actual, enviadoWebpay: true });
                        enviarFormularioWebpay(respuesta.url, respuesta.token);
                        redirigiendo = true;
                        return;
                    }
                }
            }
            if (!vigente.current) return;
            checkout = aceptar(await confirmarSiAprobado(checkout,
                () => confirmarCheckout(instance, accounts[0], actual.checkoutId)));
            if (!["PAGO_APROBADO", "CONFIRMADO"].includes(checkout.estado)) {
                setError(mensajePago(checkout));
                return;
            }
            if (!vigente.current) return;
            if (checkout?.estado !== "CONFIRMADO")
                throw new Error("Compra pendiente. Reintenta la misma operación.");
            const recuperada = await recuperarCompraConfirmada(checkout,
                () => obtenerMiCarrito(instance, accounts[0]), localStorage, claveCheckout);
            if (!vigente.current) return;
            setItems(recuperada.items);
            if (recuperada.liberado) setOperacion(null);
            setResultadoCompra({
                ordenId: checkout.ordenId,
                mensaje: actual.modalidad === "WEBPAY" ? "Compra confirmada con Webpay Plus." : "Compra confirmada con pago simulado aprobado.",
                items: checkout.articulos,
                cantidadItems: checkout.articulos.length,
                total: checkout.importePago,
            });
        } catch (err) {
            let mensaje = err.message;
            if (err.status === 412) {
                limpiar();
                mensaje = "La autorización ya no está vigente. Pulsa Comprar con Webpay para validar de nuevo.";
            }
            if (err.status === 409) {
                try {
                    const guardada = leerOperacion(localStorage.getItem(claveCheckout));
                    const pendiente = await seleccionarCompra(guardada,
                        id => consultarCheckout(instance, accounts[0], id),
                        () => consultarPendientes(instance, accounts[0]), localStorage, claveCheckout);
                    if (vigente.current) setOperacion(leerOperacion(localStorage.getItem(claveCheckout)));
                    if (esPagoPendiente(pendiente))
                        mensaje = "Hay un pago pendiente. Retoma esa compra para consultar su estado.";
                } catch (recuperacion) { mensaje = recuperacion.message; }
            }
            if (vigente.current) {
                if (resultadoWebpay && !comprobada) setVerificacion({ estado: "ERROR", mensaje });
                else setError(mensaje + " La operación se conserva para reintentar.");
            }
        } finally {
            ocupado.current = redirigiendo;
            if (vigente.current && !redirigiendo) setConfirmando(false);
        }
    };

    const recuperarRetorno = useEffectEvent(() => manejarCheckout());
    useEffect(() => {
        if (resultadoWebpay && persistenciaLista && isAuthenticated && !retornoProcesado.current) {
            retornoProcesado.current = true;
            recuperarRetorno();
        }
    }, [resultadoWebpay, persistenciaLista, isAuthenticated]);

    const manejarEnviarComprobante = async (event) => {
        event.preventDefault();

        if (enviandoCorreo) return;

        setMensajeCorreo("");
        setErrorCorreo("");

        if (!resultadoCompra?.ordenId) {
            setErrorCorreo("No se encontró el número de la orden.");
            return;
        }

        if (!accounts[0]) {
            setErrorCorreo("Necesitas iniciar sesión nuevamente.");
            return;
        }

        setEnviandoCorreo(true);

        try {
            const respuesta = await enviarComprobante(
                instance,
                accounts[0],
                resultadoCompra.ordenId,
                correo.trim()
            );

            if (!respuesta) return;

            setMensajeCorreo(respuesta.mensaje);
        } catch (err) {
            setErrorCorreo("No se pudo solicitar el comprobante: " + err.message);
        } finally {
            setEnviandoCorreo(false);
        }
    };

    if (!isAuthenticated) {
        return (
            <Layout>
                <h2>Carrito</h2>
                <p>Necesitas iniciar sesión para ver tu carrito.</p>
                <Boton onClick={() => instance.loginRedirect(loginRequest)}>
                    Iniciar sesión
                </Boton>
            </Layout>
        );
    }

    if (cargando) return <Layout><p>Cargando carrito...</p></Layout>;

    if (resultadoCompra) {
        return (
            <Layout>
                <h2>Carrito</h2>
                <div className="checkoutConfirmacion">
                    <h3>Comprobante de compra</h3>
                    <p>Orden N.º {resultadoCompra.ordenId}</p>
                    <p>{resultadoCompra.mensaje}</p>

                    <div className="checkoutDetalleLista">
                        {resultadoCompra.items?.map((item, index) => (
                            <div key={index} className="checkoutDetalleItem">
                                <ImagenCatalogo imagen={imagenes.get(String(item.productoId))} nombre={item.nombreProducto} />
                                <div className="checkoutDetalleNombre">{item.nombreProducto}</div>
                                <div className="checkoutDetalleFila">
                                    <span>Cantidad: {item.cantidad}</span>
                                    <span>Precio unidad: <Precio valor={item.precioUnitario} /></span>
                                </div>
                                <div className="checkoutDetalleSubtotal">
                                    Subtotal: <Precio valor={item.subtotal} />
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="checkoutDivisor" />

                    <p>Productos comprados: {resultadoCompra.cantidadItems}</p>
                    <p className="checkoutTotal">Total: <Precio valor={resultadoCompra.total} /></p>

                    <div className="checkoutDivisor" />

                    <form
                        className="comprobanteFormulario"
                        onSubmit={manejarEnviarComprobante}
                    >
                        <label htmlFor="correoComprobante">
                            Recibir comprobante por correo
                        </label>

                        <input
                            id="correoComprobante"
                            name="correo"
                            type="email"
                            autoComplete="email"
                            placeholder="tu-correo@ejemplo.com"
                            value={correo}
                            onChange={(event) => {
                                setCorreo(event.target.value);
                                setMensajeCorreo("");
                                setErrorCorreo("");
                            }}
                            required
                            maxLength={254}
                            disabled={enviandoCorreo}
                        />

                        <Boton
                            type="submit"
                            disabled={enviandoCorreo || !resultadoCompra.ordenId}
                        >
                            {enviandoCorreo ? "Solicitando envío..." : "Enviar comprobante"}
                        </Boton>

                        {mensajeCorreo && (
                            <p role="status">{mensajeCorreo}</p>
                        )}

                        {errorCorreo && (
                            <p className="carritoError" role="alert">
                                {errorCorreo}
                            </p>
                        )}
                    </form>
                    <Link to="/ordenes" className="boton botonLinea">
                        Ver mis órdenes
                    </Link>
                    <Boton onClick={() => { setResultadoCompra(null); navigate("/carrito"); }}>Volver al carrito</Boton>
                </div>
            </Layout>
        );
    }

    const total = items.reduce((acc, item) => acc + item.precioUnitario * item.cantidad, 0);
    const pagoPendiente = operacion && (esPagoPendiente(operacion) || operacion.estado === "CONFIRMADO"
        || (operacion.modalidad === "SIMULADO" && operacion.estado !== "RECHAZADO"));
    const edicionBloqueada = confirmando || verificacion.estado !== "LISTA" || !persistenciaLista ||
        (Boolean(operacion) && operacion.estado !== "RECHAZADO");
    const esperandoPago = ["PENDIENTE", "AUTORIZADO"].includes(validacion?.estado);

    return (
        <Layout>
            <h2>Carrito</h2>

            {error && !(pagoPendiente && error === mensajePago(operacion)) && <p className="carritoError" role="alert">{error}</p>}
            {pagoPendiente && (!error || error === mensajePago(operacion)) && (
                <p className="carritoAvisoPendiente" role="status">
                    {mensajePago(operacion)}
                </p>
            )}

            {verificacion.estado === "ERROR" && <>
                <p className="carritoError" role="alert">{verificacion.mensaje}</p>
                <Boton variante="linea" onClick={revisarPendientes}>Consultar compras pendientes</Boton>
            </>}
            {verificacion.estado === "CONSULTANDO" && !confirmando &&
                <p role="status">Consultando compras pendientes...</p>}

            {(items.length > 0 || operacion) && (confirmando || verificacion.estado === "LISTA") && (
                <div className="carritoResumen carritoPago">
                    {confirmando ? <Boton disabled>Procesando...</Boton> : pagoPendiente ? (
                        <Boton onClick={() => { limpiar(); manejarCheckout(); }} disabled={!persistenciaLista}>
                            {operacion.estado === "PAGO_APROBADO" ? "Reintentar confirmación" : "Retomar compra"}
                        </Boton>
                    ) : (
                        <div>
                            {operacion?.estado === "RECHAZADO" && error !== mensajePago(operacion) && <p role="status">{mensajePago(operacion)}</p>}
                            {bloqueo?.estado === "BLOQUEADO" && <p><span role="status">Compra bloqueada temporalmente.</span> Quedan {bloqueo.segundosRestantes} s.</p>}
                            {bloqueo?.estado === "CONSULTANDO" && <p role="status">Comprobando si puedes comprar...</p>}
                            {bloqueo?.estado === "ERROR" && <>
                                <p role="alert">No pudimos consultar el estado de la protección antifraude.</p>
                                <Boton variante="linea" onClick={comprobarBloqueo}>Comprobar bloqueo</Boton>
                            </>}
                            {validacion?.estado === "NO_VIGENTE" && <p role="status">Validación finalizada. Puedes validar la compra de nuevo.</p>}
                            {validacion?.estado === "ERROR" && <p role="alert">{validacion.mensaje}</p>}
                            <div className="carritoAccionWebpay">
                                <img className="carritoLogoWebpay" src="/logowebpay-plus.png" alt="Webpay Plus" width="746" height="301" />
                                <Boton disabled={!persistenciaLista || items.length === 0 || Boolean(bloqueo)}
                                    onClick={() => { setError(null); validar(); }}>
                                    Comprar con Webpay
                                </Boton>
                            </div>
                            {esperandoPago && <p className="carritoEsperaWebpay" role="status">
                                <span className="carritoIndicadorEspera" aria-hidden="true" />Esperando...
                            </p>}
                        </div>
                    )}
                </div>
            )}
            {items.length === 0 ? (
                <p>Tu carrito está vacío. <Link to="/">Ver catálogo</Link></p>
            ) : (
                <>
                    <div className="carritoLista">
                        {items.map((item) => (
                            <div key={item.id} className="carritoItem">
                                <ImagenCatalogo imagen={imagenes.get(String(item.productoId))} nombre={item.nombreProducto} />
                                <div className="carritoItemInfo">
                                    <span className="carritoItemId">ID: {item.productoId}</span>
                                    <span className="carritoItemNombre">{item.nombreProducto}</span>
                                    <Precio valor={item.precioUnitario} />
                                </div>

                                <div className="carritoItemCantidad">
                                <button disabled={edicionBloqueada} onClick={() => manejarCambioCantidad(item.id, item.cantidad - 1)}>-</button>
                                    <span>{item.cantidad}</span>
                                <button disabled={edicionBloqueada} onClick={() => manejarCambioCantidad(item.id, item.cantidad + 1)}>+</button>
                                </div>

                                <Boton disabled={edicionBloqueada} variante="linea" onClick={() => manejarEliminar(item.id)}>
                                    Eliminar
                                </Boton>
                            </div>
                        ))}
                    </div>

                    <div className="carritoResumen">
                        <span>Total</span>
                        <Precio valor={total} />
                    </div>
                </>
            )}
        </Layout>
    );
}
