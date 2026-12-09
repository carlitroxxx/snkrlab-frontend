# Analítica en vivo

Ruta /analitica dentro del basename existente de React Router, protegida por
RutaProtegida Administrador y sesión Microsoft. Reportes permanece independiente.
La autorización efectiva del socket la realiza Mensajero con el JWT firmado.

Configurar al compilar para AWS:

VITE_WEBSOCKET_URL=wss://0m295gosra.execute-api.us-east-1.amazonaws.com/production

Usar .env.production o las variables del proceso de build. En local dejar la
variable sin definir en .env/.env.local para mostrar «Conexión no configurada»,
o configurar explícitamente el endpoint deseado. No existe fallback automático
al entorno AWS. Vite incorpora esta variable al ejecutar npm run build.
No se cambiaron archivos de entorno ni se desplegó el resultado.

Se reutilizan apiRequest y acquireTokenSilent de MSAL para obtener el access token
de la API SNKRLAB (write-read), nunca User.Read/Graph ni ID token. El token viaja
en access_token durante el handshake WSS, según el README de Lambdas. No se
registra ni persiste la URL. Excluir query strings de logs externos.
Renovación un minuto antes de vencer o del límite de dos horas; reconexión con
espera creciente hasta 30 segundos y timeout del handshake de 15 segundos.
Si Azure exige interacción, volver a iniciar sesión. Logout y desmontaje cierran
el socket y cancelan los temporizadores, incluso con adquisición de token pendiente.

Interpretación confirmada en NavegacionConsumer de recomendaciones:
1 = visita; 3 = un evento de agregado (no tres unidades); -1 = eliminación,
sin restar visitas ni agregados. Array de eventos del contrato de la guía 14.
Deduplicación por eventoId durante la sesión administrativa de la pestaña.
No se recupera historial; los eventos tardíos se cuentan cuando son recibidos,
independientemente de su fecha de origen. No representa visitantes únicos,
ventas ni todas las visitas del sitio: el consumidor descarta usuarios anónimos.
Ranking por visitas; nombres desde listarProductos, ID como alternativa si falta.

El período comienza al verificar el rol Administrador de la cuenta Microsoft.
TelemetriaProvider mantiene la conexión por encima de las rutas, aunque Analítica
no esté abierta. En sessionStorage se guardan la cuenta, la hora de inicio,
los contadores, el ranking, los IDs para deduplicar y hasta 30 incidencias.
Al recargar se vuelve a verificar el rol y se restaura la medición de esa cuenta.
Cerrar sesión o cambiar de cuenta descarta la medición anterior. Si el navegador
impide guardar, la sesión abierta sigue contando en memoria.

Las reconexiones conservan los contadores y pueden dejar huecos. La vista muestra
la última recepción y el estado de la conexión para identificar esas interrupciones.

`npm test` usa React StrictMode y dobles de identidad y WebSocket para probar
la navegación, el almacenamiento y el cambio de sesión. Para una prueba de
extremo a extremo, iniciar el frontend local con VITE_WEBSOCKET_URL de un entorno
ya habilitado y generar eventos de navegación con una cuenta Cliente autenticada
mientras otra pestaña tiene una cuenta Administrador de Azure.
