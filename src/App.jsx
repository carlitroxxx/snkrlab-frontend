import { Routes, Route } from "react-router-dom";
import { Catalogo } from "./pages/Catalogo";
import { DetalleProducto } from "./pages/DetalleProducto";
import { Carrito } from "./pages/Carrito";
import { MisOrdenes } from "./pages/MisOrdenes.jsx";
import { Reportes } from "./pages/Reportes";
import { Analitica } from "./pages/Analitica";
import { ProductosAdmin } from "./pages/ProductosAdmin";
import { PerfilProvider } from "./features/auth/PerfilContext";
import { RutaProtegida } from "./features/auth/RutaProtegida";
import { TelemetriaProvider } from "./features/analitica/TelemetriaProvider";

import { ResultadoWebpay } from "./pages/ResultadoWebpay";

function App() {
    return (
        <PerfilProvider>
            <TelemetriaProvider>
                <Routes>
                    <Route path="/pago/resultado" element={<ResultadoWebpay />} />
                    <Route path="/" element={<Catalogo />} />

                    <Route
                        path="/producto/:id"
                        element={<DetalleProducto />}
                    />

                    <Route element={<RutaProtegida rol="Cliente" />}>
                        <Route path="/carrito" element={<Carrito />} />
                        <Route path="/ordenes" element={<MisOrdenes />} />
                    </Route>

                    <Route element={<RutaProtegida rol="Administrador" />}>
                        <Route path="/reportes" element={<Reportes />} />
                        <Route path="/analitica" element={<Analitica />} />
                        <Route path="/admin/productos" element={<ProductosAdmin />} />
                    </Route>
                </Routes>
            </TelemetriaProvider>
        </PerfilProvider>
    );
}

export default App;
