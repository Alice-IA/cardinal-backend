# Especificación de requisitos

Sistema: ALICE (AliceAI), asistente personal con IA y memoria persistente
Autor: Jesus Cendejas, matrícula 00544774
Curso: Ingeniería de Software I (SIS3407), Universidad Anáhuac Querétaro
Versión: 1.1
Fecha de la última actualización: 2 de diciembre de 2026

## 1. Propósito y alcance

Propósito del documento: fijar qué debe hacer ALICE en la beta privada y con qué criterio se acepta cada parte. Sirve para tres cosas. Primero, que la dupla construya contra lo mismo. Segundo, que el operador apruebe o rechace una entrega sin discutir interpretaciones. Tercero, que las pruebas automatizadas del servicio de cuentas y las pruebas de contrato de la puerta pública tengan un origen escrito. El documento describe comportamiento observable, no diseño interno.

Alcance del sistema: el recorrido del producto empieza antes del registro. Primero hay un formulario público de solicitud de acceso en el portal: cualquier persona pide un lugar en la beta sin crear cuenta. El operador aprueba o rechaza la solicitud desde su panel. Si la aprueba, sale un correo con un enlace de registro de un solo uso y un código de promoción ligado a ese correo. La persona crea su cuenta con ese enlace, verifica su correo con un código de seis dígitos y, en la pantalla de suscripción, canjea el código de promoción en lugar de una tarjeta, con lo que obtiene el primer mes sin costo. Ese canje activa la suscripción y dispara el alta de su servidor. De ahí en adelante, ALICE da a cada suscriptor una asistente con memoria que vive en un servidor propio del usuario, no en su computadora. Así funciona con la computadora apagada. El usuario conversa por una app de escritorio, con texto y voz, y la asistente recuerda lo hablado entre sesiones. El alcance incluye: la solicitud pública, la aprobación o el rechazo en el panel del operador, la invitación con enlace y código de promoción, el registro solo por invitación, la verificación del correo, el canje del código de promoción, el inicio y cierre de sesión, la validación del pago de 20 USD mensuales a partir del segundo mes, el aprovisionamiento de un servidor por cuenta, el panel del usuario con el estado de ese servidor, la fecha de vencimiento de su periodo y la descarga de la aplicación, la conversación en tiempo real, la descarga de archivos del espacio de trabajo, la actualización de la versión instalada y la exportación de la memoria antes de cancelar. También incluye el aviso previo al vencimiento con la solicitud de un método de pago, y la suspensión y la cancelación por impago, con aviso y siete días de gracia.

Fuera del alcance: app para teléfono; más de una asistente por cuenta; memoria compartida entre usuarios; enlace temporal a una web que corre en el servidor de un usuario (ya existe en el prototipo, se especifica en la versión 2 de este documento); cobro automático con pasarela de pago, que incluye el cargo del segundo mes y el alta de un método de pago que se cobre solo; facturación y comprobantes fiscales; migración de memoria desde otros asistentes; idiomas distintos del español; acuerdo de nivel de servicio con reembolsos; panel de métricas de negocio.

Estado del proyecto al cierre de esta versión: pre-beta, en desarrollo. Existen pruebas automatizadas del servicio de cuentas y pruebas de contrato de la puerta pública. Falta cerrar el aprovisionamiento automático, el inicio de sesión en la app y el recorrido completo de solicitud, invitación, verificación y canje.

## 2. Usuarios y su contexto

Hay cuatro tipos de usuario y dos estados especiales que cambian lo que cada uno puede hacer. El solicitante pidió acceso desde el formulario público y todavía no tiene cuenta: solo puede esperar la respuesta del operador. El suscriptor es la persona aprobada que ya canjeó su código de promoción, tiene servidor y conversa. El operador es Jesus, que aprueba solicitudes, valida pagos y actualiza versiones durante la beta. El desarrollador es la dupla del curso, que construye y prueba. El suscriptor del primer mes sin método de pago es un estado del mismo suscriptor: entró con código de promoción y no dejó tarjeta, así que el sistema tiene que avisarle antes de que se acabe el mes y pedirle un método de pago. El suscriptor con pago vencido es otro estado: necesita salir con su memoria en la mano.

| Usuario | Qué hace hoy sin el sistema | Qué espera del sistema |
|---|---|---|
| Solicitante (todavía sin cuenta) | Se entera de la beta por un conocido y escribe para pedir acceso. No sabe si lo van a aceptar ni cuándo. | Un formulario corto y público, que no le pida crear cuenta, y una confirmación clara de que su solicitud quedó recibida sin prometerle un lugar. |
| Suscriptor (cliente de la beta privada) | Usa un asistente generalista en el navegador. Repite su contexto en cada conversación y pierde lo hablado al cerrar la pestaña. | Una asistente que lo recuerde entre sesiones, que esté disponible con su computadora apagada, que responda rápido y que no lo obligue a configurar nada técnico. |
| Suscriptor con pago vencido | No tiene historial del servicio. Se entera del corte cuando el acceso ya no funciona. | Aviso con tiempo, una semana para resolverlo, acceso completo mientras tanto y una forma de guardar lo que su asistente recuerda antes de que se cierre. |
| Operador del producto (Jesus) | Lleva el control de pagos y de servidores en hojas de cálculo y en la consola del proveedor. Entra por SSH para actualizar la versión instalada. | Un panel donde vea las solicitudes pendientes, apruebe o rechace con un clic, vea el estado de cada cuenta, valide un pago y actualice versiones sin entrar a las máquinas. Que un error de un usuario no lo obligue a revisar los demás. |
| Desarrollador de la dupla | Prueba a mano contra un servidor de desarrollo y reconstruye casos cada vez. | Requisitos con criterio comprobable, pruebas que corran sin intervención y un ambiente donde pueda romper algo sin afectar a un suscriptor real. |

Conflictos identificados entre usuarios:

El solicitante quiere entrar a conversar el mismo día que pide acceso. El operador quiere revisar cada solicitud a mano y controlar el gasto, porque el proveedor de servidores cobra por mes adelantado y no permite borrar una máquina al instante, solo cancelar su renovación. Cada alta aprobada es un mes pagado aunque el usuario se arrepienta al día siguiente. La salida es una respuesta explícita a la solicitud, el alta idempotente y un aviso claro de tiempo de espera, no un aprovisionamiento automático sin control.

El operador necesita que el código de promoción valga una sola vez y esté atado a la persona que aprobó. El usuario quiere compartirlo, sobre todo si no piensa usarlo o si quiere que un amigo pruebe la asistente. La salida es que el código quede ligado al correo aprobado, que no se pueda canjear dos veces y que la pantalla de suscripción diga con claridad que el código es personal y no un cupón para repartir.

El suscriptor espera que al cancelar desaparezcan sus datos. El operador necesita conservar la memoria el tiempo suficiente para exportarla y para resolver un reclamo. La salida es la exportación antes de cancelar y la cancelación de la renovación en lugar del borrado inmediato de la máquina.

El desarrollador quiere acceso rápido a los servidores para depurar. El suscriptor espera que nadie más entre a su servidor. La salida es que la depuración se haga por el servicio de administración con registro de quién pidió qué, no por acceso directo a la máquina.

El suscriptor pide respuestas rápidas. El operador necesita que el gasto de inferencia por cuenta no pase del presupuesto. La salida es un tope de consumo con aviso en la app, no una degradación silenciosa de la calidad.

## 3. Requisitos funcionales

### 3.1 Resumen

| ID | Nombre | Prioridad | Origen |
|---|---|---|---|
| RF-001 | Registro de cuenta solo con invitación, con enlace de un solo uso | Imprescindible | Definido por el operador, diciembre 2026 |
| RF-002 | Inicio de sesión con sesión que sobrevive al cierre de la app | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-003 | Cierre de sesión que anula el acceso del dispositivo | Importante | Supuesto pendiente de validar con la beta |
| RF-004 | Suscripción activa como condición para aprovisionar | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-005 | Aprovisionamiento de un servidor por cuenta, idempotente | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-006 | Consulta del estado del servidor desde la app | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-007 | Apertura de conversación con credencial de un solo uso | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-008 | Envío y recepción de mensajes con la asistente correcta | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-009 | Actualización de la versión de la asistente en el servidor | Importante | Definido por el operador, noviembre 2026 |
| RF-010 | Descarga de archivos del espacio de trabajo, limitada al propio | Importante | Definido por el operador, noviembre 2026 |
| RF-011 | Exportación de la memoria antes de cancelar | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-012 | Suspensión y cancelación por impago tras el periodo de gracia | Imprescindible | Definido por el operador, noviembre 2026 |
| RF-013 | Solicitud de acceso a la beta desde el formulario público | Importante | Definido por el operador, diciembre 2026 |
| RF-014 | Aprobación o rechazo de la solicitud desde el panel del operador | Importante | Definido por el operador, diciembre 2026 |
| RF-015 | Correo de invitación con enlace de registro y código de promoción | Imprescindible | Definido por el operador, diciembre 2026 |
| RF-016 | Verificación del correo con un código de seis dígitos | Imprescindible | Definido por el operador, diciembre 2026 |
| RF-017 | Canje del código de promoción sin tarjeta | Imprescindible | Definido por el operador, diciembre 2026 |
| RF-018 | Panel del usuario con el estado del servidor, el vencimiento y la descarga | Importante | Definido por el operador, diciembre 2026 |

### 3.2 Fichas

#### RF-001 Registro de cuenta solo con invitación, con enlace de un solo uso

| Campo | Contenido |
|---|---|
| Descripción | Solo se puede registrar quien recibió una invitación. La persona llega al registro desde el enlace de su correo de invitación, escribe su nombre, su correo y una contraseña, y la cuenta queda creada en estado sin verificar. El enlace es de un solo uso y caduca: abrirlo una segunda vez o después de su plazo no crea una cuenta. Sin invitación vigente no hay forma de registrarse. El correo del registro tiene que ser el mismo al que se envió la invitación. |
| Origen | Definido por el operador, diciembre 2026. El plazo de caducidad del enlace lo fija el operador y todavía no está escrito en este documento. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con una invitación vigente, el registro crea la cuenta sin verificar y la app muestra "verifica tu correo". El mismo enlace abierto una segunda vez se rechaza con un mensaje claro. Un enlace usado después de su caducidad se rechaza igual. Pedir el registro sin invitación no muestra el formulario. Un correo ya registrado no crea una segunda cuenta. Después de verificar, el mismo correo y la misma contraseña entran sin pasos extra. |
| Relacionado con | RF-015, RF-016, CU-01, CU-10, RNF-SEG-04 |

#### RF-002 Inicio de sesión con sesión que sobrevive al cierre de la app

| Campo | Contenido |
|---|---|
| Descripción | La persona entra con su correo y su contraseña. El sistema le entrega una credencial de acceso de vida corta y una credencial de renovación de vida larga. Al reabrir la app, la sesión sigue activa sin volver a escribir la contraseña, mientras la credencial de renovación siga vigente. Cada vez que se renueva, la credencial anterior deja de servir. |
| Origen | Definido por el operador, noviembre 2026. Los plazos de 15 minutos y 30 días son decisión del operador. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con datos correctos, la app abre directamente la conversación después de cerrarla y reabrirla al día siguiente. Con contraseña incorrecta, se rechaza y no se abre sesión. Pasado el plazo de la credencial de renovación, la app pide la contraseña otra vez. Una credencial de renovación ya usada no se acepta dos veces. |
| Relacionado con | RF-003, RF-007, CU-02, RNF-SEG-03 |

#### RF-003 Cierre de sesión que anula el acceso del dispositivo

| Campo | Contenido |
|---|---|
| Descripción | Al cerrar sesión, esa computadora deja de poder renovar el acceso. Las demás computadoras donde la misma cuenta esté abierta siguen trabajando, porque el cierre es por dispositivo y no global. |
| Origen | Supuesto pendiente de validar con la beta. Falta confirmar si el suscriptor espera cerrar todas las sesiones o solo la del equipo donde está. |
| Prioridad | Importante |
| Criterio de aceptación | Después de cerrar sesión en la app, reabrirla pide la contraseña. Una petición hecha con la credencial de renovación que se usaba antes del cierre se rechaza. Una segunda computadora con la misma cuenta sigue dentro. |
| Relacionado con | RF-002, CU-02, RNF-SEG-03 |

#### RF-004 Suscripción activa como condición para aprovisionar

| Campo | Contenido |
|---|---|
| Descripción | En la beta privada, el operador marca desde el panel de administración que el pago de una cuenta está validado. Antes de esa marca, el sistema no crea infraestructura para esa cuenta. La marca queda registrada con fecha, hora y autor. En el flujo de lanzamiento el primer mes no se cobra: la aprobación de la solicitud y el canje del código de promoción cubren esa marca para el primer mes, y el alta arranca sin una segunda intervención del operador. Del segundo mes en adelante la marca vuelve a ser un acto manual del operador. |
| Origen | Definido por el operador, noviembre 2026. La equivalencia entre canje del código y marca de pago del primer mes es del operador, diciembre 2026. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con una cuenta verificada y sin marca de pago ni código canjeado, no existe servidor y la app muestra "pago pendiente". Al marcar el pago, el alta arranca sin otra acción del suscriptor. Con un código de promoción válido canjeado, el alta arranca sin una segunda marca. Si la marca se retira antes de que exista el servidor, el alta se detiene. El registro de la marca incluye fecha, hora y correo del operador. |
| Relacionado con | RF-005, RF-006, RF-017, CU-03, CU-10 |

#### RF-005 Aprovisionamiento de un servidor por cuenta, idempotente

| Campo | Contenido |
|---|---|
| Descripción | Cada cuenta recibe exactamente un servidor. Si la petición de alta se repite, por reintento, por doble clic o por un reinicio del servicio, el sistema reconoce que ya hay un alta en curso o terminada para esa cuenta y no pide una segunda máquina. Si el proceso se interrumpe, al volver a arrancar se retoma lo pendiente y se reconcilia lo que quede a medias. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Criterio de aceptación | Pedir el alta dos veces con la misma cuenta deja una sola máquina registrada y un solo registro de aprovisionamiento. Si el proceso se corta a la mitad y el servicio vuelve a arrancar, el alta termina sin duplicados. Al final, el estado de la cuenta es "listo". |
| Relacionado con | RF-004, RF-006, CU-03, RNF-SEG-02, RNF-ESC-02 |

#### RF-006 Consulta del estado del servidor desde la app

| Campo | Contenido |
|---|---|
| Descripción | La app muestra en todo momento en qué punto está el servidor de la cuenta: creando, listo, con error o suspendido. Cuando hay error, indica qué puede hacer la persona: reintentar o escribir al operador. El estado se actualiza solo, sin que la persona tenga que refrescar la pantalla. Con el estado "suspendido" la conversación queda deshabilitada. |
| Origen | Definido por el operador, noviembre 2026. El umbral de 10 minutos para pasar a "listo" es supuesto pendiente de medir en la beta. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con una cuenta recién aprobada, la app muestra "creando" y cambia sola a "listo" sin reiniciar la app, en menos de 10 minutos. Si el alta falla, muestra "con error" con un botón de reintento que funciona. Si la cuenta queda suspendida por impago, muestra "suspendido" y el chat queda deshabilitado. |
| Relacionado con | RF-005, RF-012, CU-03, CU-08 |

#### RF-007 Apertura de conversación con credencial de un solo uso

| Campo | Contenido |
|---|---|
| Descripción | Para abrir una conversación, la app pide una credencial de apertura al servicio. Esa credencial sirve una sola vez, caduca a los 30 segundos y solo abre la conversación de esa cuenta. Si alguien la intercepta, no le sirve dos veces ni en otra cuenta. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Criterio de aceptación | Abrir el chat funciona con una credencial recién pedida. Reusar la misma credencial se rechaza. Usarla después de 30 segundos se rechaza. Usar la credencial de la cuenta A para abrir la conversación de la cuenta B se rechaza. |
| Relacionado con | RF-002, RF-008, CU-04, RNF-SEG-01, RNF-SEG-03 |

#### RF-008 Envío y recepción de mensajes con la asistente correcta

| Campo | Contenido |
|---|---|
| Descripción | La persona escribe o habla. El mensaje llega a la Alice de su propio servidor y la respuesta aparece en la misma conversación en fragmentos, mientras se genera. La conversación conserva el historial al cerrar y reabrir la app. Cada cuenta tiene una sola conversación abierta a la vez. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Criterio de aceptación | Un mensaje enviado desde la app recibe la respuesta de la asistente del servidor de esa cuenta, y el historial completo sigue ahí al reabrir la app. Con dos cuentas activas al mismo tiempo, cada respuesta llega solo a la conversación de su dueño. Si el servidor no responde, la app avisa y ofrece reintentar sin perder lo escrito. Al abrir la conversación en una segunda ventana, la primera se cierra. |
| Relacionado con | RF-007, RF-010, CU-04, RNF-REN-01, RNF-DIS-01 |

#### RF-009 Actualización de la versión de la asistente en el servidor

| Campo | Contenido |
|---|---|
| Descripción | El operador pide desde el panel la actualización de la versión instalada en el servidor de una cuenta. El único dato que escribe es la versión destino. El servidor aplica el cambio y vuelve a atender conversaciones con el historial intacto. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Importante |
| Criterio de aceptación | Con la versión destino como único parámetro, el panel confirma el cambio y la cuenta reporta la nueva versión. Una versión inexistente devuelve error y no cambia nada. Al terminar, la conversación anterior sigue disponible con su historial. |
| Relacionado con | CU-06, RNF-MAN-01, RNF-SEG-02 |

#### RF-010 Descarga de archivos del espacio de trabajo, limitada al propio

| Campo | Contenido |
|---|---|
| Descripción | La persona pide un archivo que su asistente generó o guardó. La app muestra lo que hay en su espacio y descarga el archivo elegido. Nadie puede descargar archivos de otra cuenta, ni siquiera con la ruta exacta. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Importante |
| Criterio de aceptación | Con un archivo en el espacio de la cuenta A, la descarga desde A entrega el archivo íntegro. La misma petición desde la cuenta B, aun con la ruta correcta, se rechaza sin entregar contenido. Una ruta fuera del espacio de la cuenta se rechaza. Cada intento rechazado queda registrado. |
| Relacionado con | RF-008, CU-05, RNF-SEG-01 |

#### RF-011 Exportación de la memoria antes de cancelar

| Campo | Contenido |
|---|---|
| Descripción | Antes de que la suscripción se cancele, la persona puede descargar un archivo con lo que su Alice recuerda de ella. La opción aparece en el aviso de pago y en la pantalla de la cuenta. La exportación funciona mientras la cuenta esté activa o en periodo de gracia. |
| Origen | Definido por el operador, noviembre 2026. El formato del archivo sigue como supuesto pendiente de validar con la beta. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con una cuenta en gracia, la exportación entrega un archivo legible que contiene lo que la asistente recuerda. Después de la cancelación, la opción ya no aparece. El archivo solo se entrega al dueño de la cuenta. |
| Relacionado con | RF-012, CU-07, RNF-DIS-02 |

#### RF-012 Suspensión y cancelación por impago tras el periodo de gracia

| Campo | Contenido |
|---|---|
| Descripción | Cuando el pago no se valida en la fecha, el sistema avisa, deja siete días de gracia con acceso completo y solo al final cancela la suscripción. Al cancelar, el servidor se apaga y el acceso queda cerrado. La máquina no se destruye: se cancela su renovación, porque el proveedor no permite borrarla al instante. Quien entró con código de promoción no dejó tarjeta, así que este mismo requisito cubre el caso del primer mes: unos días antes del vencimiento el sistema avisa y pide agregar un método de pago, y la suspensión ocurre solo si llega la fecha sin método de pago y sin pago validado. |
| Origen | Definido por el operador, noviembre 2026. El aviso previo al vencimiento y la solicitud de un método de pago cuando no hay ninguno registrado son del operador, diciembre 2026. Los siete días son decisión del operador. El medio del aviso sigue como supuesto pendiente de validar con la beta. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con el pago sin validar, la cuenta recibe el aviso y conserva acceso completo durante siete días. Al octavo día queda suspendida, el chat se cierra y el mensaje explica el motivo y ofrece exportar. Con una cuenta del primer mes y sin método de pago, el aviso llega antes de la fecha de vencimiento y pide agregar uno; si nadie lo agrega, la cuenta entra al periodo de gracia en la fecha y se suspende al octavo día. Si el pago se valida o se agrega el método de pago dentro de la gracia, la cuenta sigue sin interrupción y el aviso desaparece. Una cuenta reactivada vuelve a usar el servidor que ya tenía, sin crear otro. |
| Relacionado con | RF-011, RF-006, RF-018, CU-08 |

#### RF-013 Solicitud de acceso a la beta desde el formulario público

| Campo | Contenido |
|---|---|
| Descripción | Cualquier persona pide acceso a la beta desde el portal, sin crear cuenta. El formulario pide nombre, correo y motivo. Al enviarlo, la pantalla confirma que la solicitud quedó recibida y dice que falta la revisión del operador. No promete que la persona quede dentro ni da una fecha de respuesta. Una persona pide una sola vez con el mismo correo. |
| Origen | Definido por el operador, diciembre 2026. Si la solicitud debe avisar por correo que quedó recibida sigue como supuesto pendiente de validar con la beta. |
| Prioridad | Importante |
| Criterio de aceptación | Con los tres campos llenos, el envío guarda la solicitud y la pantalla muestra que quedó recibida y en revisión, sin decir "aprobada". Sin correo válido, el formulario no se envía y explica por qué. Enviar dos veces el mismo correo no crea una segunda solicitud. Un correo que ya tiene cuenta o invitación vigente no puede pedir acceso otra vez. |
| Relacionado con | RF-014, RF-015, CU-09, RNF-USA-02 |

#### RF-014 Aprobación o rechazo de la solicitud desde el panel del operador

| Campo | Contenido |
|---|---|
| Descripción | El operador ve en su panel las solicitudes recibidas y aprueba o rechaza cada una. Por cada correo hay un solo registro: si la misma persona pide acceso dos veces, no aparece dos veces en la lista ni se le aprueba dos veces. La decisión queda registrada con fecha, hora y autor. Al aprobar, la solicitud pasa a la invitación. Al rechazar, no se envía nada más a esa persona. |
| Origen | Definido por el operador, diciembre 2026. Si el rechazo se avisa por correo sigue como supuesto pendiente de validar con la beta. |
| Prioridad | Importante |
| Criterio de aceptación | Con dos solicitudes del mismo correo, el panel muestra una sola fila y una sola decisión. Al aprobar, el estado cambia a "aprobada" con fecha, hora y correo del operador, y sale la invitación. Al rechazar, el estado queda "rechazada" y no se envía invitación. Una solicitud ya decidida no se puede aprobar dos veces. |
| Relacionado con | RF-013, RF-015, CU-09, RNF-USA-02 |

#### RF-015 Correo de invitación con enlace de registro y código de promoción

| Campo | Contenido |
|---|---|
| Descripción | Al aprobar una solicitud, el sistema manda un correo al correo aprobado con dos cosas: un enlace de registro de un solo uso, que caduca, y un código de promoción atado a ese correo. El enlace y el código valen solo para esa persona y para ese correo. El correo es el único destinatario de la invitación. |
| Origen | Definido por el operador, diciembre 2026. El plazo de caducidad del enlace y la forma del código de promoción están pendientes de definir con el operador. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con una solicitud aprobada, el correo llega al correo aprobado y contiene un enlace de registro y un código de promoción. El enlace abre el registro de RF-001. Un segundo uso del mismo enlace se rechaza. El código recibido no sirve en una cuenta con otro correo. Si el correo no llega, el operador puede reenviar la invitación desde el panel sin abrir una segunda solicitud ni una segunda aprobación. |
| Relacionado con | RF-001, RF-014, RF-017, CU-09, CU-10, RNF-SEG-04 |

#### RF-016 Verificación del correo con un código de seis dígitos

| Campo | Contenido |
|---|---|
| Descripción | Al crear la cuenta, el sistema envía al correo un código de seis dígitos. La cuenta no queda activa hasta que la persona escribe ese código en la app. El código caduca y se puede pedir otro, con un límite de intentos por hora. Mientras no verifique, la persona no entra, no canjea nada y la cuenta no genera costos. |
| Origen | Definido por el operador, diciembre 2026. El plazo de caducidad del código y el límite de intentos por hora están pendientes de definir con el operador. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con la cuenta recién creada, entrar sin verificar se rechaza y la app muestra "verifica tu correo". Con el código correcto, la cuenta queda activa y la sesión abre. Un código ya usado se rechaza. Un código vencido se rechaza y la app ofrece pedir otro. Al pasar el límite de intentos, se rechaza el código y la app avisa cuándo puede pedir otro. Un código pedido para un correo no sirve en otro. |
| Relacionado con | RF-001, RF-017, CU-10, RNF-USA-02 |

#### RF-017 Canje del código de promoción sin tarjeta

| Campo | Contenido |
|---|---|
| Descripción | En la pantalla de suscripción, la persona escribe el código de promoción en lugar de una tarjeta. Si el código es válido, la suscripción queda activa por un mes sin costo y el alta del servidor arranca sola. Un código no se puede canjear dos veces, ni desde una cuenta con un correo distinto al aprobado. Nadie deja método de pago en este paso y la pantalla lo dice antes de canjear. |
| Origen | Definido por el operador, diciembre 2026. Falta que el operador confirme si el mes se cuenta desde el canje o desde la aprobación de la solicitud. |
| Prioridad | Imprescindible |
| Criterio de aceptación | Con una cuenta verificada del correo aprobado y un código válido, el canje activa la suscripción por un mes y dispara el alta del servidor; el panel muestra "creando". El mismo código canjeado una segunda vez se rechaza. El código canjeado desde una cuenta con otro correo se rechaza y no activa nada. Un código caducado se rechaza con un mensaje claro. Al terminar el canje, la cuenta no tiene método de pago registrado y la app lo advierte junto con la fecha de vencimiento. |
| Relacionado con | RF-004, RF-005, RF-012, RF-015, RF-018, CU-10, RNF-SEG-04 |

#### RF-018 Panel del usuario con el estado del servidor, el vencimiento y la descarga

| Campo | Contenido |
|---|---|
| Descripción | Al entrar, la persona cae en su panel y no en la conversación. Es la misma pantalla de estado de RF-006, ahora con la etapa previa: el panel muestra el estado del servidor como solicitud aprobada, creando, listo, con error o suspendido. Muestra también la fecha en que vence su periodo y un botón para descargar la aplicación de escritorio. Cuando el estado es "listo", desde el mismo panel abre la conversación. |
| Origen | Definido por el operador, diciembre 2026. Los sistemas operativos que cubre la descarga y el formato del instalador siguen como supuesto pendiente de validar con la beta. |
| Prioridad | Importante |
| Criterio de aceptación | Con una cuenta aprobada que todavía no canjea, el panel muestra "solicitud aprobada". Después del canje cambia solo a "creando" y luego a "listo", sin reiniciar la app. La fecha de vencimiento mostrada es la del mes que se activó con el código. El botón de descarga entrega el instalador de la aplicación y la aplicación instalada abre con esa cuenta. Con la cuenta suspendida, el panel muestra "suspendido" y la conversación queda cerrada. |
| Relacionado con | RF-006, RF-012, RF-017, RF-005, CU-10, CU-11, RNF-USA-02 |

## 4. Requisitos no funcionales

### 4.1 Resumen

| ID | Atributo | Nombre | Prioridad | Origen |
|---|---|---|---|---|
| RNF-SEG-01 | Seguridad | Aislamiento entre cuentas | Imprescindible | Definido por el operador, noviembre 2026 |
| RNF-SEG-02 | Seguridad | Credenciales de capacidad nunca en claro | Imprescindible | Definido por el operador, noviembre 2026 |
| RNF-SEG-03 | Seguridad | Credenciales de vida corta y de un solo uso | Imprescindible | Definido por el operador, noviembre 2026 |
| RNF-SEG-04 | Seguridad | Invitación y código de promoción de un solo uso | Imprescindible | Definido por el operador, diciembre 2026 |
| RNF-DIS-01 | Disponibilidad | Arranque autónomo del servicio | Imprescindible | Definido por el operador, noviembre 2026 |
| RNF-DIS-02 | Disponibilidad | Recuperación sin pérdida de memoria | Imprescindible | Supuesto pendiente de validar con la beta |
| RNF-REN-01 | Rendimiento | Primer fragmento de respuesta | Imprescindible | Definido por el operador, noviembre 2026 |
| RNF-USA-01 | Usabilidad | Alta sin ayuda en menos de 3 minutos | Importante | Supuesto pendiente de validar con la beta |
| RNF-USA-02 | Usabilidad | Recorrido completo hasta el panel en menos de 5 minutos | Importante | Supuesto pendiente de validar con la beta |
| RNF-MAN-01 | Mantenibilidad | Actualización masiva sin acceso manual | Importante | Definido por el operador, noviembre 2026 |
| RNF-ESC-01 | Escalabilidad y costo | Presupuesto de inferencia por cuenta | Imprescindible | Definido por el operador, noviembre 2026 |
| RNF-ESC-02 | Escalabilidad y costo | Costo de infraestructura por cuenta | Importante | Supuesto pendiente de validar con la beta |

### 4.2 Fichas

#### Seguridad

##### RNF-SEG-01 Aislamiento entre cuentas

| Campo | Contenido |
|---|---|
| Atributo de calidad | Seguridad |
| Descripción | Cada cuenta solo puede ver y operar su propio servidor. Ninguna petición autenticada como una cuenta alcanza datos, archivos ni la conversación de otra, aunque conozca la dirección o la ruta exacta. |
| Métrica | Con dos cuentas y dos servidores, el 100% de los casos de la suite de aislamiento se rechaza cuando los ejecuta la cuenta A contra el servidor de B. Los casos son: leer datos de la cuenta, descargar un archivo, abrir la conversación y enviar un mensaje. Cero excepciones en la corrida de aceptación. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Por qué importa | La promesa del producto es una asistente privada por persona. Una fuga entre cuentas termina la beta y con ella el proyecto. |
| Afecta a | RF-007, RF-008, RF-010, CU-04, CU-05 |

##### RNF-SEG-02 Credenciales de capacidad nunca en claro

| Campo | Contenido |
|---|---|
| Atributo de calidad | Seguridad |
| Descripción | La credencial que da control sobre el servidor de una cuenta no se guarda ni viaja en claro. Solo el servicio que la usa la recupera, y la recuperación deja registro. |
| Métrica | Revisión de la base de datos, de los registros de la aplicación y del tráfico entre servicios: 0 apariciones de la credencial en claro. La prueba corre sobre una cuenta de prueba con datos reales de forma; cualquier aparición detiene la entrega. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Por qué importa | Quien tenga esa credencial puede leer la memoria del usuario. Es el activo más sensible del sistema. |
| Afecta a | RF-005, RF-009, RF-010, CU-03, CU-06 |

##### RNF-SEG-03 Credenciales de vida corta y de un solo uso

| Campo | Contenido |
|---|---|
| Atributo de calidad | Seguridad |
| Descripción | Las credenciales que abren una conversación caducan rápido y no se reutilizan. Las de acceso duran minutos y las de renovación rotan en cada uso, con detección de reuso. |
| Métrica | La credencial de apertura caduca a los 30 s y rechaza el segundo uso en el 100% de los intentos de la suite. La credencial de acceso caduca a los 15 min: una petición hecha a los 16 min se rechaza en el 100% de los casos. El reuso de una credencial de renovación ya usada se rechaza y anula la cadena completa de esa sesión. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Por qué importa | Un enlace o una credencial filtrada no debe abrir la memoria de nadie por tiempo indefinido. |
| Afecta a | RF-002, RF-003, RF-007, CU-02, CU-04 |

##### RNF-SEG-04 Invitación y código de promoción de un solo uso

| Campo | Contenido |
|---|---|
| Atributo de calidad | Seguridad |
| Descripción | Ni el enlace de invitación ni el código de promoción se pueden usar dos veces. Después de caducar quedan inutilizables: no los canjea nadie, ni el dueño del correo. Un código ya canjeado no vuelve a servir aunque se escriba otra vez, y no sirve en una cuenta con otro correo. |
| Métrica | En una prueba de 5 intentos de reuso por enlace de invitación y por código de promoción, 0 reutilizaciones exitosas. Con el enlace o el código ya caducados, 5 de 5 intentos de registro o canje se rechazan. Cero excepciones en la corrida de aceptación. |
| Origen | Definido por el operador, diciembre 2026 |
| Prioridad | Imprescindible |
| Por qué importa | Un código que se puede repetir o compartir convierte el primer mes gratis en un mes gratis para cualquiera, y cada canje levanta una máquina que el operador ya pagó por mes adelantado. |
| Afecta a | RF-001, RF-015, RF-017, CU-09, CU-10 |

#### Disponibilidad

##### RNF-DIS-01 Arranque autónomo del servicio

| Campo | Contenido |
|---|---|
| Atributo de calidad | Disponibilidad |
| Descripción | El servidor del usuario se recupera solo después de un reinicio de la máquina. La asistente vuelve a atender sin que nadie entre a la consola ni ejecute un comando. |
| Métrica | Tras reiniciar la máquina del usuario, el servicio levanta solo y responde una conversación completa en menos de 60 s, en 5 de 5 reinicios de la prueba, sin intervención humana. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Por qué importa | El operador no puede estar pendiente de cada máquina. Un servidor que no vuelve solo es una cuenta caída y un correo de reclamo. |
| Afecta a | RF-008, CU-04 |

##### RNF-DIS-02 Recuperación sin pérdida de memoria

| Campo | Contenido |
|---|---|
| Atributo de calidad | Disponibilidad |
| Descripción | Ninguna Alice pierde su memoria ante la caída de su servidor. Si la máquina no vuelve, la cuenta se recupera en otra y conserva lo que la asistente recordaba. |
| Métrica | En 3 caídas simuladas con apagado forzado, 0 cuentas pierden el contenido de su memoria y cada cuenta vuelve a conversar con su historial en menos de 24 h. |
| Origen | Supuesto pendiente de validar con la beta. La ventana de 24 h y la existencia de un respaldo de la memoria no están confirmadas por el operador. |
| Prioridad | Imprescindible |
| Por qué importa | La memoria es lo único que el usuario no puede reconstruir. Perderla es perder el motivo por el que paga. |
| Afecta a | RF-008, RF-011, CU-04, CU-07 |

#### Rendimiento

##### RNF-REN-01 Primer fragmento de respuesta

| Campo | Contenido |
|---|---|
| Atributo de calidad | Rendimiento |
| Descripción | La respuesta empieza a aparecer rápido en la conversación. El usuario ve texto antes de que la respuesta esté completa. |
| Métrica | Con el servidor ya arrancado, el primer fragmento de texto llega a la app en menos de 2 s en 18 de 20 peticiones consecutivas desde la app, en una red doméstica de la beta. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Por qué importa | La espera sin señal de avance es la causa más común de que alguien cierre la app y no vuelva. |
| Afecta a | RF-008, CU-04 |

#### Usabilidad

##### RNF-USA-01 Alta sin ayuda en menos de 3 minutos

| Campo | Contenido |
|---|---|
| Atributo de calidad | Usabilidad |
| Descripción | Una persona nueva completa el registro, verifica su correo y llega a su primera respuesta sin instrucciones y sin ayuda del operador, con el servidor ya aprovisionado. El recorrido completo desde la invitación hasta el panel, que incluye el canje del código de promoción, se mide aparte en RNF-USA-02. |
| Métrica | 8 de 10 personas nuevas, sin guía previa, completan el registro, la verificación y llegan a su primera respuesta en menos de 3 minutos, cronometrado desde la pantalla de registro. Ninguna necesita escribir al operador. |
| Origen | Supuesto pendiente de validar con la beta. El número de personas y el umbral están por confirmar. |
| Prioridad | Importante |
| Por qué importa | En la beta cada alta la revisa una persona. Si el usuario se atora, el operador se convierte en soporte de tiempo completo. |
| Afecta a | RF-001, RF-002, RF-006, CU-01, CU-02 |

##### RNF-USA-02 Recorrido completo hasta el panel en menos de 5 minutos

| Campo | Contenido |
|---|---|
| Atributo de calidad | Usabilidad |
| Descripción | Una persona ya aprobada recorre sin ayuda el registro, la verificación del correo y el canje del código de promoción, y llega a su panel. No escribe al operador y no necesita instrucciones aparte del correo de invitación. |
| Métrica | El 100% de los recorridos de la prueba de aceptación completa registro, verificación, canje y llegada al panel en menos de 5 minutos, cronometrado desde que la persona abre el enlace del correo de invitación. Cero personas piden ayuda al operador durante el recorrido. |
| Origen | Supuesto pendiente de validar con la beta. El umbral de 5 minutos es del operador; falta medirlo con personas reales. |
| Prioridad | Importante |
| Por qué importa | Cada paso extra entre la aprobación y el panel es una persona que escribe al operador o abandona antes de canjear. En la beta el operador es una sola persona. |
| Afecta a | RF-001, RF-016, RF-017, RF-018, CU-10, CU-11 |

#### Mantenibilidad

##### RNF-MAN-01 Actualización masiva sin acceso manual

| Campo | Contenido |
|---|---|
| Atributo de calidad | Mantenibilidad |
| Descripción | El operador actualiza la versión de la asistente en los servidores de todos los usuarios desde el panel, sin entrar a las máquinas y sin pedirle nada a los usuarios. |
| Métrica | Actualizar la versión en todos los servidores de la beta en menos de 10 minutos, sin entrar por SSH a ninguno, con 0 cuentas que queden sin reportar versión al final del proceso. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Importante |
| Por qué importa | Con un servidor por usuario, cualquier cambio manual se multiplica por el número de cuentas. Es el costo operativo que decide si el negocio escala. |
| Afecta a | RF-009, CU-06 |

#### Escalabilidad y eficiencia de costo

##### RNF-ESC-01 Presupuesto de inferencia por cuenta

| Campo | Contenido |
|---|---|
| Atributo de calidad | Escalabilidad y eficiencia de costo |
| Descripción | Cada cuenta tiene un presupuesto mensual de inferencia. El gasto no lo rebasa y, al agotarlo, el sistema corta el consumo y avisa en la app en lugar de seguir gastando. |
| Métrica | Al cierre de mes, 0 cuentas con gasto de inferencia por encima del presupuesto asignado. Al agotar el presupuesto, la siguiente petición se rechaza con aviso visible en la app en el 100% de los casos de la prueba. |
| Origen | Definido por el operador, noviembre 2026 |
| Prioridad | Imprescindible |
| Por qué importa | Con una suscripción de 20 USD al mes, una cuenta que gasta sin tope se come el margen de varias cuentas sanas. |
| Afecta a | RF-008, RF-012, CU-04, CU-08 |

##### RNF-ESC-02 Costo de infraestructura por cuenta

| Campo | Contenido |
|---|---|
| Atributo de calidad | Escalabilidad y eficiencia de costo |
| Descripción | El costo mensual de servidor por cuenta deja margen frente al ingreso de 20 USD. Como el proveedor cobra por mes adelantado y no permite borrar una máquina al instante, el cálculo se hace por meses completos y no por días de uso. |
| Métrica | Al cierre de mes, el costo de servidor por cuenta no pasa del 30% del ingreso mensual, es decir 6 de 20 USD. Una cuenta cancelada a mitad de mes se cuenta como mes completo en el cálculo. |
| Origen | Supuesto pendiente de validar con la beta. El 30% es una meta de la dupla, no una cifra confirmada por el operador. |
| Prioridad | Importante |
| Por qué importa | Con 10 cuentas y un costo por cuenta mayor a 6 USD, la beta no se sostiene ni con el primer mes pagado por el operador. |
| Afecta a | RF-005, RF-012, CU-03, CU-08 |

## 5. Casos de uso

### CU-01 Registrarse y verificar el correo

Actor: persona nueva. Objetivo: tener una cuenta verificada y lista para el alta.

Precondición: la persona recibió una invitación a la beta privada y tiene un correo válido.

Flujo principal:
1. La persona abre el enlace de registro que llegó a su correo de invitación.
2. Escribe su nombre, el correo al que llegó la invitación y una contraseña.
3. El sistema crea la cuenta en estado sin verificar y envía un código de seis dígitos al correo.
4. La persona escribe el código en la app.
5. El sistema marca la cuenta como verificada y la app permite entrar.
6. La app abre la pantalla de suscripción y pide el código de promoción.

Flujo alterno de error: si el correo ya está registrado, no se crea otra cuenta y se ofrece recuperar el acceso. Si el enlace ya se usó o caducó, se rechaza y la persona tiene que pedir otra invitación al operador. Si el código de verificación es incorrecto o caducó, se rechaza y se puede pedir otro con un límite de intentos. Si el mensaje no llega en 5 minutos, la app ofrece reenviarlo con un límite de intentos por hora.

### CU-02 Iniciar sesión, reabrir la app y cerrar sesión

Actor: suscriptor con cuenta verificada. Objetivo: entrar, seguir dentro al reabrir y salir cuando quiera.

Precondición: cuenta verificada y app instalada.

Flujo principal:
1. La persona escribe su correo y su contraseña.
2. El sistema valida y entrega las credenciales de acceso y de renovación.
3. La app abre la pantalla de estado del servidor, o la conversación si la cuenta ya está lista.
4. La persona cierra la app y la reabre al día siguiente: entra directo, sin contraseña.
5. Cuando quiere salir, elige cerrar sesión.
6. La app borra las credenciales del equipo y el sistema anula la renovación de ese equipo.

Flujo alterno de error: con contraseña incorrecta, se rechaza sin decir si el correo existe y la espera crece con cada intento. Con la credencial de renovación vencida, la app pide la contraseña otra vez. Si llega una credencial de renovación ya usada, se anula la cadena completa de esa sesión y se pide la contraseña. Sin red, la app no cierra la sesión: solo avisa.

### CU-03 Activar la suscripción y poner el servidor en marcha

Actor: operador del producto. Participa el suscriptor. Objetivo: que la cuenta tenga su servidor y pueda conversar.

Precondición: cuenta verificada y suscripción activa, por canje del código de promoción o por validación del pago hecha por el operador. En la beta, el primer mes lo cubre el código de promoción.

Flujo principal:
1. El operador abre el panel de administración y busca la cuenta.
2. Marca el pago como validado.
3. El sistema registra la marca con fecha, hora y autor, y encola el alta del servidor.
4. La app del suscriptor muestra "creando" y se actualiza sola.
5. El sistema crea el servidor, lo configura y arranca el servicio de la asistente.
6. El estado pasa a "listo" y la app lo refleja sin reiniciar.
7. El suscriptor abre la conversación y conversa con su Alice.

Flujo alterno de error: si el alta se pide dos veces, el sistema no crea una segunda máquina y el panel muestra el alta ya existente. Si el proveedor falla, el estado queda en "con error" con botón de reintento, y el reintento tampoco duplica. Si el operador retira la marca antes de que el servidor exista, el proceso se detiene. Si el alta pasa de 10 minutos, la app avisa al suscriptor y el panel marca la cuenta para revisión.

### CU-04 Conversar con la Alice

Actor: suscriptor. Objetivo: hablar con su asistente por texto o voz y que recuerde lo hablado.

Precondición: cuenta en estado "listo" y sesión abierta.

Flujo principal:
1. La app pide una credencial de apertura al servicio.
2. La app abre la conversación con esa credencial.
3. La persona escribe o dicta su mensaje.
4. El mensaje llega a la Alice del servidor de su cuenta.
5. La respuesta aparece en fragmentos en la misma conversación.
6. La conversación queda guardada y sigue ahí al reabrir la app.

Flujo alterno de error: con credencial vencida o ya usada, la app pide otra y reintenta una vez. Si el servidor está reiniciando, la app avisa "tu Alice está arrancando" y reintenta sola. Sin presupuesto de inferencia, aparece un mensaje claro y el texto escrito no se pierde. Si se abre la conversación en una segunda ventana, la primera se cierra y solo queda una activa.

### CU-05 Descargar un archivo del espacio de trabajo

Actor: suscriptor. Objetivo: bajar a su computadora un archivo que su Alice generó.

Precondición: cuenta en estado "listo" y sesión abierta.

Flujo principal:
1. La persona abre la lista de archivos de su espacio.
2. Elige un archivo.
3. El sistema confirma que el archivo pertenece a esa cuenta.
4. La descarga empieza y termina.
5. El archivo queda en la carpeta de descargas del equipo.

Flujo alterno de error: si la petición es por un archivo de otra cuenta, se rechaza sin entregar contenido y el intento queda registrado. Si la ruta queda fuera del espacio de la cuenta, se rechaza. Si el archivo ya no existe, aparece un mensaje claro. Si la cuenta está suspendida, la descarga queda bloqueada.

### CU-06 Actualizar la versión de la asistente en un servidor

Actor: operador del producto. Objetivo: dejar una cuenta en una versión concreta sin entrar a la máquina.

Precondición: cuenta con servidor en estado "listo".

Flujo principal:
1. El operador abre la ficha de la cuenta en el panel.
2. Escribe la versión destino, único dato del cambio.
3. Confirma la actualización.
4. El sistema pide el cambio al servicio de administración del servidor.
5. El servidor instala la versión y reinicia la asistente.
6. La cuenta reporta la nueva versión y el panel la muestra.

Flujo alterno de error: con una versión inexistente, el panel devuelve error y no cambia nada. Si la versión pedida es la misma que ya está instalada, se informa y no se reinicia. Si la instalación falla a la mitad, el servidor vuelve a la versión anterior y el panel lo reporta. Si la cuenta está suspendida, la actualización se rechaza.

### CU-07 Exportar la memoria antes de cancelar

Actor: suscriptor en periodo de gracia. Objetivo: guardar lo que su Alice recuerda antes de que la cuenta se cancele.

Precondición: cuenta activa o en gracia.

Flujo principal:
1. La persona abre el aviso de pago.
2. Elige exportar la memoria.
3. El sistema reúne el contenido de la memoria de esa Alice.
4. Entrega un archivo descargable.
5. La app confirma que la descarga terminó y sugiere guardarla.

Flujo alterno de error: con la cuenta ya cancelada, la opción no aparece. Si el servidor no responde, se reintenta y, si sigue sin responder, el operador puede exportar desde el panel. Si alguien pide exportar la memoria de otra cuenta, se rechaza y queda registrado.

### CU-08 Suspender y cancelar por impago

Actor: sistema. Participan el operador y el suscriptor. Objetivo: cerrar el acceso cuando no hay pago, sin sorpresas.

Precondición: suscripción con fecha de pago vencida y sin validar.

Flujo principal:
1. El sistema avisa al suscriptor el día del vencimiento y muestra el aviso en la app.
2. Corre el periodo de gracia de siete días con acceso completo.
3. Si el operador valida el pago, el aviso desaparece y la cuenta sigue igual.
4. Si no hay pago al octavo día, la cuenta pasa a "suspendido", el chat se cierra y el servidor se apaga.
5. La suscripción se cancela y se cancela la renovación de la máquina.
6. El acceso queda cerrado después de la última oportunidad de exportar.

Flujo alterno de error: con el pago validado el séptimo día, la cuenta no se interrumpe y el aviso se retira. Si el suscriptor pide exportar durante la suspensión, se permite una última descarga antes del cierre definitivo. Si el operador reactiva una cuenta cancelada, se levanta el servidor que ya existía y no se crea otro.

### CU-09 Solicitar acceso a la beta

Actor: solicitante, persona que todavía no tiene cuenta. Objetivo: pedir un lugar en la beta y quedar seguro de que su solicitud se recibió.

Precondición: ninguna. No hace falta cuenta ni invitación.

Flujo principal:
1. La persona abre el portal y elige pedir acceso.
2. Llena nombre, correo y motivo.
3. Envía el formulario.
4. El sistema guarda la solicitud ligada a ese correo.
5. La pantalla confirma que la solicitud quedó recibida y que falta la revisión del operador.
6. La persona espera el correo de invitación.

Flujo alterno de error: si el correo ya tiene una solicitud, no se crea otra y se avisa que ya está registrada. Si el correo ya tiene cuenta o invitación vigente, se rechaza con un mensaje que manda a iniciar sesión. Si el nombre o el motivo van vacíos, el formulario no se envía y marca el campo. Si el envío falla por red, se avisa y se conserva lo escrito para reintentar.

### CU-10 Verificar el correo y canjear el código de promoción

Actor: persona aprobada. Participa el operador, que aprobó su solicitud. Objetivo: dejar la cuenta activa, con el primer mes sin costo y con su servidor en marcha.

Precondición: la solicitud fue aprobada y la persona recibió el correo de invitación con el enlace de registro y el código de promoción.

Flujo principal:
1. La persona abre el enlace de registro de su correo de invitación.
2. Escribe su nombre, el correo aprobado y una contraseña.
3. El sistema crea la cuenta sin verificar y envía un código de seis dígitos a ese correo.
4. La persona escribe el código y la cuenta queda verificada.
5. La app abre la pantalla de suscripción con el campo para el código de promoción.
6. La persona escribe el código que recibió y lo canjea.
7. El sistema activa la suscripción por un mes sin costo, sin pedir tarjeta, y dispara el alta del servidor.
8. La persona cae en su panel y ve el estado de su servidor.

Flujo alterno de error: con el enlace ya usado o caducado, se rechaza y se le pide al operador otra invitación. Con el código de verificación incorrecto o vencido, se rechaza y se puede pedir otro hasta el límite de intentos. Con un código de promoción de otro correo, ya canjeado o caducado, se rechaza sin activar nada y la pantalla explica el motivo. Si el alta del servidor falla, el panel queda en "con error" con botón de reintento y la suscripción sigue activa.

### CU-11 Descargar la aplicación desde el panel

Actor: suscriptor. Objetivo: tener la aplicación instalada en su computadora y abrirla con su cuenta.

Precondición: cuenta verificada y sesión abierta.

Flujo principal:
1. La persona entra a su panel.
2. Elige descargar la aplicación.
3. El sistema entrega el instalador de la aplicación.
4. La descarga empieza y termina.
5. La persona instala, abre la aplicación y entra con su cuenta.

Flujo alterno de error: si la descarga se corta, se puede reiniciar sin afectar la cuenta. Si la sesión se cerró, el panel pide entrar otra vez antes de descargar. Si la cuenta está suspendida, la descarga se rechaza y el panel explica el motivo. Si no hay instalador para el sistema operativo del equipo, el panel lo dice y ofrece escribir al operador.

## 6. Trazabilidad

| Requisito | Origen | Caso de uso | Elemento del prototipo |
|---|---|---|---|
| RF-001 | Definido por el operador, diciembre 2026 | CU-01, CU-10 | Pantalla de registro por invitación y pantalla de verificación de correo |
| RF-002 | Definido por el operador, noviembre 2026 | CU-02 | Pantalla de inicio de sesión |
| RF-003 | Supuesto pendiente de validar con la beta | CU-02 | Pantalla de cuenta, opción cerrar sesión |
| RF-004 | Definido por el operador, noviembre 2026 | CU-03, CU-10 | Panel de administración, ficha de cuenta |
| RF-005 | Definido por el operador, noviembre 2026 | CU-03, CU-10 | Panel de administración, registro de aprovisionamiento |
| RF-006 | Definido por el operador, noviembre 2026 | CU-03, CU-08 | Pantalla de estado del servidor |
| RF-007 | Definido por el operador, noviembre 2026 | CU-04 | Pantalla de chat, apertura de la conversación |
| RF-008 | Definido por el operador, noviembre 2026 | CU-04 | Pantalla de chat |
| RF-009 | Definido por el operador, noviembre 2026 | CU-06 | Panel de administración, ficha de versión |
| RF-010 | Definido por el operador, noviembre 2026 | CU-05 | Pantalla de archivos del espacio de trabajo |
| RF-011 | Definido por el operador, noviembre 2026 | CU-07 | Pantalla de exportación de memoria y aviso de pago |
| RF-012 | Definido por el operador, noviembre 2026 | CU-08 | Aviso de pago, panel del usuario y pantalla de estado del servidor |
| RF-013 | Definido por el operador, diciembre 2026 | CU-09 | Formulario público de solicitud de acceso |
| RF-014 | Definido por el operador, diciembre 2026 | CU-09 | Panel de aprobación del operador |
| RF-015 | Definido por el operador, diciembre 2026 | CU-09, CU-10 | Correo de invitación y panel de aprobación del operador |
| RF-016 | Definido por el operador, diciembre 2026 | CU-01, CU-10 | Pantalla de verificación de correo |
| RF-017 | Definido por el operador, diciembre 2026 | CU-10 | Pantalla de suscripción con campo de código |
| RF-018 | Definido por el operador, diciembre 2026 | CU-10, CU-11 | Panel del usuario con estado del servidor, fecha de vencimiento y descarga |
| RNF-SEG-01 | Definido por el operador, noviembre 2026 | CU-04, CU-05 | Suite de aislamiento entre dos cuentas y pantalla de chat |
| RNF-SEG-02 | Definido por el operador, noviembre 2026 | CU-03, CU-06 | Registro de aprovisionamiento y servicio de administración del servidor |
| RNF-SEG-03 | Definido por el operador, noviembre 2026 | CU-02, CU-04 | Pantalla de inicio de sesión y pantalla de chat |
| RNF-SEG-04 | Definido por el operador, diciembre 2026 | CU-09, CU-10 | Correo de invitación, pantalla de registro y pantalla de suscripción con campo de código |
| RNF-DIS-01 | Definido por el operador, noviembre 2026 | CU-04 | Pantalla de chat después de un reinicio del servidor |
| RNF-DIS-02 | Supuesto pendiente de validar con la beta | CU-04, CU-07 | Pantalla de exportación de memoria |
| RNF-REN-01 | Definido por el operador, noviembre 2026 | CU-04 | Pantalla de chat, primer fragmento de respuesta |
| RNF-USA-01 | Supuesto pendiente de validar con la beta | CU-01, CU-02 | Pantalla de registro y pantalla de inicio de sesión |
| RNF-USA-02 | Supuesto pendiente de validar con la beta | CU-10, CU-11 | Pantalla de registro, pantalla de verificación de correo y panel del usuario |
| RNF-MAN-01 | Definido por el operador, noviembre 2026 | CU-06 | Panel de administración, actualización por versión |
| RNF-ESC-01 | Definido por el operador, noviembre 2026 | CU-04, CU-08 | Pantalla de chat, aviso de presupuesto agotado |
| RNF-ESC-02 | Supuesto pendiente de validar con la beta | CU-03, CU-08 | Panel de administración, costo por cuenta |

## 7. Registro de cambios

| Fecha | Requisito | Qué cambió | Por qué |
|---|---|---|---|
| 2026-12-01 | Documento completo | Versión inicial del documento, versión 1.0 | Primera entrega del curso y base para las pruebas automatizadas del servicio de cuentas y los contratos de la puerta pública |
| 2026-12-02 | Varios (RF-001, RF-004, RF-012, RF-013 a RF-018, RNF-SEG-04, RNF-USA-02, CU-01, CU-09 a CU-11) | Se agregaron los requisitos del flujo de solicitud, invitación, verificación y canje de código de promoción, con sus fichas, casos de uso y trazabilidad. Se ajustaron el registro por invitación, la aprobación del pago y el aviso por impago. Versión 1.1 | El operador definió el flujo de lanzamiento de la beta con código promocional sin tarjeta: el producto arranca con el formulario de solicitud y el primer mes se cubre con código, no con cobro automático |

## Antes de entregar

- [x] Los dieciocho requisitos funcionales tienen un criterio de aceptación observable desde fuera.
- [x] Cada requisito declara su origen y los supuestos están marcados como tales.
- [x] Ningún requisito funcional nombra tecnología ni impone una solución.
- [x] Cada atributo de calidad tiene una métrica verificable y un umbral numérico.
- [x] Todos los requisitos funcionales y los no funcionales principales aparecen en la tabla de trazabilidad.
- [x] Cada caso de uso corresponde a un requisito y tiene flujo alterno de error.
- [x] El registro de cambios empieza en la fecha de la versión inicial, 1 de diciembre de 2026.
- [x] El alcance y lo que queda fuera están separados y sin ambigüedad.
- [ ] Revisión por la dupla.

Revisión pendiente: dupla del curso.
