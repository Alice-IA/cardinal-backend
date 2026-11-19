# Control Plane (`/api/*`) y ciclo de vida del sandbox

## OpenAPI y Endpoints Públicos

El control plane expone las rutas `/api/*` y la documentación OpenAPI 3.1 en `/docs` y `/docs/json`.

- `GET /api/agents`: Lista agentes primarios del usuario (`agentId`, `name`, `createdAt`).
- `GET /api/agents/:agentId`: Detalle del agente propio (404 si no pertenece al usuario).
- `GET /api/agents/:agentId/conversations`: Proxy hacia el sandbox.
- `POST /api/agents/:agentId/ws-ticket`: Emite ticket efímero para conexión WebSocket.
- `GET /api/sandbox`: Estado del contenedor y nodo asociado (sin exponer datos de infraestructura).
- `POST /api/sandbox/restart`: Solicita el reinicio del contenedor del usuario.

## Nota sobre `POST /api/sandbox/restart`

restart es un stub: responde 202 y no reinicia. Requiere POST /restart en cardinal-manager, que llega en el bloque de vida del contenedor.
