# Visión del producto

Autor: Jesus Cendejas (matrícula 00544774)
Fecha de la última versión: 1 de diciembre de 2026
Repositorio: GitHub, organización Alice-IA: los repositorios cardinal-backend y cardinal-gateway, más el de la app de escritorio.

## 1. Descripción del sistema

Nombre del sistema: ALICE (AliceAI)
Descripción:

ALICE es un asistente personal con inteligencia artificial: un programa con el que se conversa por texto o por voz y que, además de responder, hace tareas. Lo que lo distingue de un chat común es dónde vive. Cada usuario tiene su propia Alice en un servidor propio: una computadora rentada en internet que está prendida todo el día y que el usuario nunca ve ni administra. Por eso la Alice sigue disponible con la laptop apagada o con el usuario de viaje; por eso recuerda lo que se habló la semana pasada; y por eso el trabajo de una persona no comparte recursos con el de las demás.

La conversación ocurre en una aplicación de escritorio, con chat de texto y voz. Esa app es la puerta de la conversación: lo que el usuario escribe o dice viaja a su servidor, su Alice lo procesa con un modelo de lenguaje —el sistema de inteligencia artificial que produce las respuestas, y al acto de pedirle una se le llama inferencia— y regresa la respuesta. Desde la misma conversación la Alice puede ejecutar tareas en su servidor: buscar un archivo, generarlo, levantar una página web pequeña.

El sistema se arma con cinco piezas. cardinal-backend es la API de control: el programa central que maneja cuentas, inicios de sesión y el alta de la infraestructura de cada usuario. Guarda lo durable en PostgreSQL, una base de datos relacional, y lo que debe responderse rápido —como las sesiones— en Redis, un almacén en memoria. La autenticación usa dos credenciales: un token de acceso, que es una llave temporal que acompaña cada petición, y un refresh token que se renueva en cada uso y que se invalida si alguien lo reutiliza, de modo que un robo de llave se detecta en lugar de pasar inadvertido. Para abrir el canal de tiempo real —un WebSocket, que es una conexión abierta en los dos sentidos mientras dura la sesión— el backend entrega un ticket de un solo uso, así la llave de sesión nunca viaja en la dirección de la conexión.

cardinal-gateway es la puerta pública. Todo el tráfico del cliente entra por ahí y el gateway lo manda al servidor del usuario que corresponde. Ahí verifica el token de acceso, limita la tasa de peticiones por usuario, permite una sola conexión de tiempo real por persona y no sabe con qué proveedor de servidores se trabaja: solo distingue si el transporte lleva TLS, es decir, si va cifrado, o no. Esa ignorancia es deliberada; permite cambiar de proveedor sin tocar el gateway.

La app de escritorio es la cara visible: Electron con React —un marco para construir aplicaciones de escritorio con tecnología web—, con chat, voz y conectores hacia otros servicios. La infraestructura por usuario es un servidor privado virtual, o VPS, que se crea desde cero con cloud-init, el mecanismo que ejecuta la configuración inicial la primera vez que la máquina enciende. Ahí corre letta-code, el agente de Letta —la plataforma de agentes con memoria persistente sobre la que está construida ALICE— como servicio del sistema operativo, para que vuelva a levantarse solo después de un reinicio. Junto a él vive un servicio propio de administración con tres endpoints: actualizar la versión, descargar archivos y publicar un enlace temporal a una web que corra en esa máquina.

La quinta pieza es LiteLLM, el intermediario que pide las respuestas al modelo. Cada usuario tiene ahí su llave virtual con un presupuesto mensual, así el gasto se mide por persona y se puede cambiar de modelo sin entrar a las máquinas de los usuarios. El negocio es una suscripción de 20 dólares al mes. En la beta privada el primer mes no cuesta: la suscripción se activa con un código de promoción, que es una clave de un solo uso, atada a una persona aprobada, y que hace las veces de cupón durante la beta; al registrarse no se pide tarjeta. El cobro automático con Stripe llega en una fase posterior.

Delante de esas cinco piezas está la cara pública del sistema: el portal web, en alice.argus-ai.dev. Es la pieza que complementa a la app de escritorio: por el portal se entra y en la app se trabaja. En el portal se solicita el acceso, se crea la cuenta, se canjea el código y se llega al panel, donde el usuario ve el estado de su servidor y descarga la aplicación. Ahí no se conversa con Alice; la conversación empieza cuando la app se abre contra un servidor que ya existe.

El recorrido es en orden. La persona llena un formulario público de solicitud con su nombre, su correo y para qué quiere a Alice, sin crear cuenta todavía. Si el operador la aprueba desde su panel, le llega un correo con un enlace de registro y un código de promoción. Con ese enlace crea su cuenta y verifica el correo con un código de seis dígitos. Al terminar el registro entra a la pantalla de suscripción, canjea el código en lugar de meter tarjeta y obtiene el primer mes sin costo, igual que el modelo de Nous Research con Hermes. El canje es lo que crea el servidor de esa persona y registra su dirección en el gateway; de ahí cae en su panel, descarga la aplicación y entra con su cuenta.

## 2. Problema y usuarios

El problema:

Hoy un asistente de inteligencia artificial vive en dos lugares que no sirven para acompañar a alguien de verdad: la nube del proveedor o la computadora del usuario. En la nube, la memoria y el historial son de quien vende el servicio, el modelo cambia cuando al proveedor le conviene y el asistente no toca los archivos ni las herramientas de la persona. En la computadora, el asistente se apaga cuando se apaga la máquina, no se puede consultar desde otro lado y hay que administrarlo. En los dos casos el usuario no puede dejar trabajo corriendo ni tener la certeza de que lo que le contó a su asistente va a seguir ahí el año que entra. ALICE ataca las dos mitades: la memoria es del usuario y vive en un servidor que él paga, disponible todo el tiempo.

Cómo se resuelve hoy sin el sistema:

Con un chat comercial en el navegador, que es fácil pero deja la memoria en manos del proveedor y no puede tocar archivos ni ejecutar nada. Con un asistente local sobre la propia máquina, de los que se instalan con Ollama o con interfaces como Open WebUI: privado, pero muere cuando se apaga la computadora y no hay acceso remoto. Con automatizaciones tipo Zapier o n8n, que ejecutan flujos pero no conversan ni recuerdan. O rentando y administrando un VPS por cuenta propia: es lo mismo que hace ALICE, pero exige saber Linux, servicios, certificados y respaldos. Esta última opción es la más cercana y explica por qué el producto existe: mucha gente quiere el resultado y no quiere el oficio.

Usuarios del sistema:

| Tipo de usuario | Qué necesita del sistema | Qué le preocupa |
| --- | --- | --- |
| Solicitante (todavía sin cuenta) | Saber si fue aceptado y qué sigue: si su solicitud quedó registrada, cuándo le llega el correo y qué tiene que hacer para entrar | Llenar sus datos y no recibir nunca respuesta; que el correo de invitación se vaya a spam o parezca falso; no saber si hizo bien el trámite |
| Usuario final de la beta | Que su Alice esté disponible siempre y desde cualquier lugar; que recuerde lo hablado antes; que sus archivos y su memoria estén a salvo y sean suyos | Perder lo que le contó a su Alice, que su información se mezcle con la de otros, que le corten el servicio sin aviso, no entender qué está pagando |
| Operador y administrador | Controlar el costo por usuario, suspender a quien no paga, actualizar a todos sin entrar máquina por máquina y ver qué pasó cuando algo falla | Que una máquina creada de más le cueste un mes completo, que alguien queme el presupuesto de inferencia, que un enlace público se use para abuso bajo su dominio |
| Desarrollador (la misma persona con otro sombrero) | Reproducir una falla con evidencia, publicar una versión sin romper datos y tener pruebas que digan si el cambio rompió algo | Que un cambio en el gateway rompa el contrato con la app, que una migración de base borre cuentas, gastar el poco tiempo en tareas manuales repetidas |

Un conflicto entre usuarios:

El conflicto más caro está en compartir. El usuario quiere poder mandar un enlace a lo que corre en su servidor y bajar sus archivos sin límites: es su máquina y es su contenido. El operador, en cambio, sirve ese contenido bajo su dominio y paga el tráfico; un enlace público abierto es, en la práctica, contenido que él hospeda, y una descarga masiva le pega al ancho de banda del servidor del usuario y a su reputación. Los dos tienen razón, así que la decisión de diseño es que ningún enlace sea permanente: se publica desde el servicio de administración de la propia máquina, nace con caducidad y el operador puede revocarlo sin entrar a la conversación del usuario. Eso implica que la app nunca promete "comparte para siempre" y que el enlace temporal es la única forma de exponer algo; el costo de esa decisión es que el usuario tiene que generar el enlace otra vez cuando expira, y se le dice desde el primer momento en lugar de dejarlo descubrirlo.

Hay un segundo conflicto, más chico y más frecuente: el código de promoción. El operador quiere que cada código valga una sola vez y esté atado a una persona aprobada, porque un código suelto es un mes de servidor regalado a quien lo encuentre. El usuario quiere compartirlo con un amigo, porque "total es gratis". Los dos tienen razón desde su lado, y la decisión de diseño es que el código se canjea solo desde una cuenta ya verificada con el correo que fue aprobado: si el amigo quiere entrar, tiene que haber sido aprobado también. El costo es que el usuario no puede regalar su mes, y se le dice al recibir la invitación en lugar de dejarlo intentarlo.

## 3. Alcance

Dentro del alcance

Entra todo lo que hace falta para que una persona tenga su Alice funcionando. La entrada al producto: la solicitud pública de acceso en el portal, la aprobación desde el panel del operador, el correo de invitación con enlace de registro y código de promoción, la verificación de correo por código de seis dígitos, el canje del código de promoción sin tarjeta —que es lo que activa la suscripción y dispara el alta del servidor—, el panel del usuario con el estado de su servidor y la descarga de la aplicación de escritorio. Cuentas y sesión: registro, token de acceso, refresh con rotación y detección de reuso, y ticket de un solo uso para abrir el WebSocket. Aprovisionamiento de un servidor por usuario, creado con cloud-init y con letta-code corriendo como servicio, de modo que sobreviva a un reinicio. Chat de texto y voz a través del gateway, con una sola conexión por usuario. Actualización de versión por el endpoint del servicio de administración, para no entrar a cada máquina. Descarga de archivos y publicación del enlace temporal a una web que corra en el servidor del usuario. Control de gasto: una llave virtual de LiteLLM por usuario con presupuesto mensual. Y el panel de administración, donde el operador aprueba solicitudes y entrega códigos, y donde en la beta se avisa del impago, se dan los siete días de gracia y se cancela.

Explícitamente fuera del alcance

Quedan fuera, por ahora: la aplicación móvil nativa; varios agentes por usuario; la colaboración entre usuarios sobre una misma Alice; un marketplace de skills, es decir, extensiones que la Alice podría instalar; el cobro automático con tarjeta y la renovación automática, que entran cuando exista Stripe; el autoactualizado de la aplicación de escritorio, porque por ahora la descarga es manual; la migración de una Alice de un servidor a otro; y el hospedaje de modelos propios en la infraestructura del operador.

Por qué queda fuera:

Las razones no son las mismas. La app móvil queda fuera porque no cambia la promesa: el trabajo pesado ya ocurre en el servidor, y una app nativa duplicaría el mantenimiento de una interfaz que apenas funciona en local; cuando importe, un cliente web que se adapte a la pantalla del teléfono cubre el caso. Varios agentes por usuario quedan fuera porque cada agente extra multiplica el consumo de inferencia y el presupuesto hoy es por usuario, no por agente; abrirlo antes de tener el control de gasto probado sería regalar dinero. El marketplace de skills supone revisar y responder por código de terceros, algo que una persona sola no puede sostener. La migración entre servidores queda fuera porque el proveedor no borra máquinas al instante y una mudanza sin exportación e importación de memoria probadas es la forma más fácil de perder los datos de un cliente. El cobro automático con tarjeta y la renovación automática se postergan porque, sin usuarios de pago todavía, automatizar el cobro es trabajo que no rinde: el código de promoción cubre la beta completa y nadie deja tarjeta que cobrar. El autoactualizado de la app queda fuera porque hoy la descarga es manual y la versión se sube por el endpoint del servicio de administración; automatizar el instalador es comodidad, no una pieza que falte. El hospedaje de modelos propios queda fuera porque exigiría comprar y mantener equipo con tarjetas gráficas para correr modelos grandes, y el producto no se trata de vender cómputo.

## 4. Tipo de sistema y restricciones

Tipo de sistema: Web y SaaS.

Por qué es de ese tipo:

SaaS significa software como servicio: el cliente no instala el sistema, lo usa por internet y paga una renta recurrente. ALICE encaja por tres razones que se sostienen juntas. Es multiusuario: muchas personas usan el mismo producto a la vez, cada una con su propia Alice y sus propios datos, y la separación entre ellas es parte del diseño. Es de acceso remoto: el servidor está encendido en internet y el usuario lo alcanza desde donde esté, sin tener la computadora prendida. Y tiene cobro recurrente: la suscripción de 20 dólares al mes es lo que paga la infraestructura, y el ciclo de vida de cada cuenta depende de si el pago sigue vivo. También tiene rasgos de sistema de información, porque su valor está en los datos que guarda —cuenta, pagos, presupuesto, memoria de la Alice— y en conservarlos bien; lo digo sin cambiar la clasificación principal, porque lo que define el producto no es el papeleo de esos datos sino el servicio continuo y el cobro.

Atributos de calidad que impone:

| Atributo | Por qué importa en mi caso | Qué pasa si no se cumple |
| --- | --- | --- |
| Seguridad y aislamiento entre usuarios | Cada quien conversa cosas privadas y su Alice puede leer y escribir archivos en su servidor; el gateway y el backend son el único camino hacia esas máquinas | Una sola fuga de memoria o de archivos entre dos usuarios termina el producto y la confianza; con datos personales de por medio hay además exposición legal |
| Disponibilidad | La promesa central es que funciona con la PC apagada; si el servidor del usuario no responde, el cliente no tiene nada que abrir | El usuario concluye que pagó por un chat caro y regresa al de siempre; la suscripción deja de justificarse |
| Rendimiento percibido en la conversación | Se conversa por voz y por texto, y la espera entre hablar y oír la respuesta define si se siente un asistente o una consulta | El usuario deja la voz, escribe menos y cancela; el retraso del gateway o el arranque del modelo se sienten como que el producto no sirve |
| Mantenibilidad | Una persona sola tiene que actualizar a todos los usuarios sin entrar máquina por máquina | Cada versión se vuelve una tarde de trabajo manual por cliente; con decenas de usuarios es imposible y se dejan de publicar mejoras |
| Control del gasto | Cada respuesta cuesta dinero de inferencia y la suscripción es fija, de 20 dólares al mes | Un usuario intensivo se come el margen de varios; sin presupuesto por usuario el negocio pierde dinero justo cuando crece |

Reglas de negocio que ya identifiqué:

Una sola instancia activa por usuario. Una persona tiene una Alice, una máquina y una conexión abierta; el gateway rechaza la segunda conexión de tiempo real en lugar de abrir otra. Si esto no se respeta, dos sesiones escriben sobre la misma memoria y el agente se contradice a sí mismo.

El alta sigue al canje del código, siempre. Toda cuenta nace sin servidor y solo el canje de un código de promoción válido —el que activa la suscripción— dispara el aprovisionamiento. El orden inverso, crear primero y cobrar después, es tentador en la beta y no se hace.

Una máquina creada de más se paga completa. El proveedor de servidores cobra por mes adelantado y no borra una máquina al instante: cancelar solo detiene la siguiente renovación. Un error en el alta cuesta un mes de ese servidor, así que el aprovisionamiento tiene que validar antes de crear y poder deshacerse sin crear otra.

Cada usuario tiene un presupuesto de inferencia mensual. La llave virtual de LiteLLM corta el gasto por persona; agotado el presupuesto, el servidor sigue prendido pero el modelo deja de responder. Eso obliga a avisar dentro del producto antes de llegar al límite, porque un corte sin explicación se ve igual que una falla.

Un código, una persona. Ningún código de promoción se puede canjear dos veces ni desde una cuenta cuyo correo no sea el que se aprobó. Un código abierto convierte la beta en un servidor gratis para cualquiera: el que lo publique en un foro no paga nada y el operador sí. Por eso el canje compara el correo de la cuenta con el correo aprobado y marca el código como usado en la misma operación; si algo de eso falla, no se crea nada.

La aprobación es del operador, no del sistema. El sistema solo registra la solicitud y notifica; decide una persona desde su panel. Sin aprobación no hay invitación ni código, y el solicitante se queda esperando. La consecuencia es que el alta tiene un paso humano que no se puede automatizar sin inventar un criterio de aceptación, y que el correo de invitación tiene que salir de verdad y no perderse en spam.

Antes de cancelar por impago se ofrece exportar la memoria. Nadie deja método de pago al registrarse, así que al terminar el mes el impago es la regla y no la excepción: el sistema avisa unos días antes, pide agregar un método de pago y solo después suspende. El impago no borra nada de inmediato: hay aviso, siete días de gracia y, antes del corte, la posibilidad de descargar la memoria de la Alice. La consecuencia es que el reloj empieza con el aviso y no con el impago, y que la exportación tiene que funcionar el día que se necesita, no el día que se prueba.

## 5. Ciclo de vida elegido

Modelo elegido: incremental e iterativo, con entregas semanales.

Por qué le conviene a este proyecto:

Trabajo por incrementos: cada semana queda una parte terminada y usable —el backend con sus pruebas automatizadas, el gateway con sus pruebas de contrato, la app corriendo en local— y vuelvo sobre lo anterior cuando aprendo algo. No hay una fase de requisitos cerrada; hay una lista que se reordena cada semana.

Los requisitos cambian seguido porque el operador es también el usuario. La primera persona que pide un cambio soy yo, y lo pido después de usar lo que acabo de construir; congelar requisitos antes de programar sería congelar una opinión. Además, el equipo es de una persona con apoyo de inteligencia artificial: no hay traspasos entre áreas, así que rehacer un módulo cuesta poco mientras el sistema esté separado en piezas, y documentar de más cuesta tiempo que no tengo. También dependo de proveedores externos que se mueven solos: el proveedor de infraestructura ya cambió dos veces, y Letta, LiteLLM y los modelos avanzan rápido; un plan que dure medio año sin tocar el diseño describe un sistema que ya no existe. Y necesito enseñar algo funcionando pronto: la beta privada solo tiene sentido con usuarios reales usándola y el primer mes lo paga el operador, así que conviene llegar con poco y bueno antes que con todo y a medias.

Alternativas descartadas

Alternativa 1: modelo en cascada, con requisitos congelados, diseño completo, construcción y pruebas al final.
Por qué la descarté: los requisitos no están congelados y el proveedor de infraestructura ya cambió dos veces. Un documento de requisitos firmado hace unos meses describiría máquinas y flujos que ya no uso, y las pruebas llegarían cuando corregir sea más caro que rehacer.

Alternativa 2: Scrum formal con sus ceremonias de roles, daily, planeación de sprint, revisión con interesados y retrospectiva.
Por qué la descarté: una sola persona no puede hacer daily consigo misma ni una revisión de sprint con interesados que no existen, porque no hay cliente externo con contrato y el operador es el usuario. Las ceremonias me quitarían el tiempo que necesito para programar, y la parte útil de Scrum —entregas cortas y ajuste con lo aprendido— ya está en el modelo incremental.

## Antes de entregar

- [x] Se entiende qué es el sistema sin conocer el proyecto y sin saber del área.
- [x] Cada término técnico está explicado la primera vez que aparece.
- [x] Los tipos de usuario tienen necesidades distintas entre sí, no solo nombres distintos.
- [x] El conflicto entre usuarios describe una decisión de diseño concreta y su costo.
- [x] El alcance dice qué queda dentro, qué queda fuera y por qué.
- [x] Cada atributo de calidad tiene una consecuencia escrita para cuando no se cumple.
- [x] Las reglas de negocio no son obvias y explican qué obligan a hacer.
- [x] El ciclo de vida está justificado y las alternativas descartadas tienen una razón concreta.
- [x] No hay datos, fechas ni métricas inventadas.
