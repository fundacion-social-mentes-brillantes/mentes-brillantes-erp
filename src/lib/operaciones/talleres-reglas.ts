import type { Json, Tables } from "@/types/database"
import { esAnuladoCompleto } from "@/lib/utils/contable"
import { OperacionError, exigir } from "./errores"

// Reglas de los talleres que no tocan la base: validar un taller y sus
// preguntas, limpiar los datos de una persona y sacar las cuentas. Viven aparte
// de talleres.ts para que las pantallas del navegador las usen sin cargar el
// codigo del servidor.

export const ESTADOS_TALLER = ["borrador", "abierto", "cerrado", "realizado", "cancelado"] as const
export type EstadoTaller = (typeof ESTADOS_TALLER)[number]

export const ETIQUETA_ESTADO_TALLER: Record<EstadoTaller, string> = {
  borrador: "Borrador",
  abierto: "Inscripciones abiertas",
  cerrado: "Inscripciones cerradas",
  realizado: "Realizado",
  cancelado: "Cancelado",
}

export const TIPOS_PREGUNTA = ["texto", "opciones", "si_no"] as const
export type TipoPregunta = (typeof TIPOS_PREGUNTA)[number]

/** Una pregunta propia del formulario de inscripcion de un taller. */
export type PreguntaTaller = {
  id: string
  texto: string
  tipo: TipoPregunta
  opciones?: string[]
  obligatoria: boolean
}

export const ORIGENES_INSCRIPCION = ["manual", "invitacion", "puerta"] as const
export type OrigenInscripcion = (typeof ORIGENES_INSCRIPCION)[number]

/**
 * Por cual enlace de la invitacion se inscribio (pedido del 22 nov 2026 para la Cena de la Gratitud): el de redes
 * sociales (gente de afuera, paga de una vez) o el de la fundacion (el de siempre, se arregla por WhatsApp).
 */
export const CANALES_INSCRIPCION = ["redes", "fundacion"] as const
export type CanalInscripcion = (typeof CANALES_INSCRIPCION)[number]

/** El canal que manda la invitacion, o null si no viene o viene con otro valor (la inscripcion sigue normal). */
export function normalizarCanal(valor: unknown): CanalInscripcion | null {
  return CANALES_INSCRIPCION.find((c) => c === valor) ?? null
}

export const ETIQUETA_CANAL: Record<CanalInscripcion, string> = {
  redes: "Redes sociales",
  fundacion: "Enlace de la fundación",
}

export type Taller = Tables<"talleres">
export type InscripcionTaller = Tables<"taller_inscripciones">

const MAX_PREGUNTAS = 20
const MAX_OPCIONES = 12

// ------------------------------------------------------------ validaciones

export function textoOpcional(valor: unknown, maximo: number, etiqueta: string): string | null {
  const limpio = String(valor ?? "").trim()
  if (!limpio) return null
  if (limpio.length > maximo) throw new OperacionError(`${etiqueta} es muy largo (máximo ${maximo} caracteres).`)
  return limpio
}

/** Cedula sin puntos, espacios ni guiones: "1.020.304" y "1020304" son la misma. */
export function normalizarDocumento(valor: unknown): string | null {
  const limpio = String(valor ?? "")
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase()
  if (!limpio) return null
  if (limpio.length < 3 || limpio.length > 20) {
    throw new OperacionError("La cédula debe tener entre 3 y 20 números o letras.")
  }
  return limpio
}

/**
 * El documento como se lee en pantalla. Se guarda en un solo campo: la cedula
 * va sola ("1020304050" -> "CC 1020304050") y otro tipo lleva sus letras
 * adelante, como la tarjeta de identidad ("TI1029384756" -> "TI 1029384756")
 * o el registro civil de los menores de 7 anos ("RC1122334455" -> "RC ..."),
 * asi los manda la invitacion de la Cena de la Gratitud.
 */
export function documentoLegible(documento: string | null | undefined): string {
  const limpio = String(documento ?? "").trim()
  if (!limpio) return ""
  const [, letras, resto] = limpio.match(/^([A-Za-z]{1,4})(\d.*)$/) ?? []
  return letras ? `${letras.toUpperCase()} ${resto}` : `CC ${limpio}`
}

/** Celular solo con numeros; "+57 300 123 4567" y "3001234567" son el mismo. */
export function normalizarTelefono(valor: unknown): string | null {
  const digitos = String(valor ?? "").replace(/\D/g, "")
  if (!digitos) return null
  const sinPais = digitos.length === 12 && digitos.startsWith("57") ? digitos.slice(2) : digitos
  if (sinPais.length < 7 || sinPais.length > 15) {
    throw new OperacionError("El celular no parece válido: escribe solo los números.")
  }
  return sinPais
}

/**
 * La edad en años cumplidos, de 0 a 120. Entiende "15", "15 años" y 15; vacía
 * queda sin dato (las inscripciones de antes no la tienen).
 */
export function normalizarEdad(valor: unknown): number | null {
  const texto = String(valor ?? "").trim()
  if (!texto) return null
  const numero = texto.match(/^(\d{1,3})(?:\s*(?:años?|anos?))?$/i)?.[1]
  const edad = numero === undefined ? NaN : Number(numero)
  if (!Number.isInteger(edad) || edad > 120) throw new OperacionError("La edad debe ser un número de años, de 0 a 120.")
  return edad
}

/**
 * Si va con kit (el kit especial del taller) o sin el. Entiende true/false y
 * "si"/"no", "con"/"sin" (lo que mandan la invitacion y los formularios). Sin
 * dato queda null: las inscripciones de antes no lo tienen.
 */
export function normalizarKit(valor: unknown): boolean | null {
  if (valor === true || valor === false) return valor
  const texto = String(valor ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
  if (!texto) return null
  if (["si", "con", "con kit", "true", "1"].includes(texto)) return true
  if (["no", "sin", "sin kit", "false", "0"].includes(texto)) return false
  throw new OperacionError("Di si va con kit o sin kit.")
}

/** "Con kit", "Sin kit", o vacío si no se sabe. */
export function kitLegible(kit: boolean | null | undefined): string {
  if (kit === true) return "Con kit"
  if (kit === false) return "Sin kit"
  return ""
}

// ------------------------------------------------------------- boletas de cortesia (cupos regalados)

/**
 * Pedido de Sebastian del 22 nov 2026: alguien le regala la entrada a otra persona. Él lo llama «boleta de
 * cortesía». La inscripcion es siempre de quien va; el pago se pone en ella. Quien la dio es un dato interno: la
 * boleta solo dice «Boleta de cortesía», nunca de quien.
 * - recibido: se inscribe quien va y, si sabe, dice de quien es.
 * - regalado: la inscribe quien la da (con los datos de quien va, o «por asignar» si la fundacion escoge a quien).
 */
export type TipoCortesia = "recibido" | "regalado"
export type Cortesia = { tipo: TipoCortesia; nombre: string | null; telefono: string | null }

/** El nombre de la inscripcion de una boleta de cortesia que todavia no tiene dueño. */
export const NOMBRE_CORTESIA_POR_ASIGNAR = "Boleta de cortesía por asignar"

/**
 * Lo que manda la invitacion en `regalo`: { tipo, nombre?, telefono? }. Si no viene o viene mal, null y la
 * inscripcion sigue como siempre. Un nombre o un celular raros se descartan solos (el resto se guarda).
 */
export function normalizarCortesia(valor: unknown): Cortesia | null {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) return null
  const datos = valor as Record<string, unknown>
  const tipo = datos.tipo === "recibido" || datos.tipo === "regalado" ? datos.tipo : null
  if (!tipo) return null
  const nombre = typeof datos.nombre === "string" ? datos.nombre.trim().replace(/\s+/g, " ") : ""
  const digitos = typeof datos.telefono === "string" || typeof datos.telefono === "number" ? String(datos.telefono).replace(/\D/g, "") : ""
  return {
    tipo,
    nombre: nombre.length >= 2 && nombre.length <= 120 ? nombre : null,
    telefono: digitos.length >= 7 && digitos.length <= 15 ? digitos : null,
  }
}

/**
 * La nota interna de una boleta de cortesia: «Boleta de cortesía de Fulano (cel. 3001234567)», o «(no sabe de
 * quién)». `ocultarCelular` deja ver solo los ultimos 4 numeros. Null si no es cortesia.
 */
export function cortesiaLegible(
  inscripcion: { regalo?: string | null; regalo_de?: string | null; regalo_telefono?: string | null },
  opciones: { ocultarCelular?: boolean } = {}
): string | null {
  if (inscripcion.regalo !== "recibido" && inscripcion.regalo !== "regalado") return null
  const telefono = inscripcion.regalo_telefono
    ? opciones.ocultarCelular
      ? `•••${inscripcion.regalo_telefono.slice(-4)}`
      : inscripcion.regalo_telefono
    : null
  if (!inscripcion.regalo_de) return telefono ? `Boleta de cortesía (cel. ${telefono})` : "Boleta de cortesía (no sabe de quién)"
  return `Boleta de cortesía de ${inscripcion.regalo_de}${telefono ? ` (cel. ${telefono})` : ""}`
}

/** Hasta esta edad (incluida) se cobra como niño; desde los 16, como adulto. */
export const EDAD_MAXIMA_NINO = 15

/**
 * ¿Se cobra como niño? Lo decide la edad: hasta los 15 años si; desde los 16,
 * no (aunque tenga tarjeta de identidad). Sin edad: con registro civil es niño
 * (es para menores de 7), con cedula u otro documento es adulto, y con tarjeta
 * de identidad no se sabe (null): hay que preguntar la edad.
 */
export function esNino(persona: { documento?: string | null; edad?: number | null }): boolean | null {
  if (persona.edad !== null && persona.edad !== undefined) return persona.edad <= EDAD_MAXIMA_NINO
  const documento = String(persona.documento ?? "").trim()
  if (/^RC/i.test(documento)) return true
  if (/^TI/i.test(documento)) return null
  return false
}

/** ¿El taller cobra distinto a los niños segun lleven kit o no? */
export function tienePreciosNinos(taller: { precio_nino_con_kit?: number | string | null; precio_nino_sin_kit?: number | string | null }) {
  return (
    taller.precio_nino_con_kit !== null &&
    taller.precio_nino_con_kit !== undefined &&
    taller.precio_nino_sin_kit !== null &&
    taller.precio_nino_sin_kit !== undefined
  )
}

/**
 * Lo que paga una persona y si lleva kit, segun el taller (pedido de Sebastian
 * del 30 oct 2026 para la Cena de la Gratitud: niños hasta 15 años sin kit
 * gratis, con kit 60.000; desde los 16, el valor normal y con kit). Si el taller
 * tiene precios para niños: desde los 16 van siempre con kit y pagan el valor del
 * taller; un niño escoge, y paga el valor de con kit o el de sin kit. Si no los
 * tiene, todos pagan el valor del taller y el kit queda como venga.
 */
export function valorYKitDeInscripcion(
  taller: { precio: number | string; precio_nino_con_kit?: number | string | null; precio_nino_sin_kit?: number | string | null },
  persona: { documento?: string | null; edad?: number | null; kit?: boolean | null }
): { valor: number; kit: boolean | null } {
  const precio = Number(taller.precio || 0)
  const kit = persona.kit ?? null
  if (!tienePreciosNinos(taller)) return { valor: precio, kit }
  const nino = esNino(persona)
  if (nino === null) {
    throw new OperacionError(`Escribe la edad: los niños hasta ${EDAD_MAXIMA_NINO} años pagan distinto según el kit.`)
  }
  if (!nino) return { valor: precio, kit: true }
  if (kit === null) throw new OperacionError("Di si el niño va con kit o sin kit: cambia lo que paga.")
  return { valor: Number(kit ? taller.precio_nino_con_kit : taller.precio_nino_sin_kit), kit }
}

/** La edad como se lee en pantalla: "15 años", "1 año". */
export function edadLegible(edad: number | null | undefined): string {
  if (edad === null || edad === undefined) return ""
  return `${edad} ${edad === 1 ? "año" : "años"}`
}

// ------------------------------------------------------------- reenviar la boleta por WhatsApp

/** El numero para wa.me: un celular colombiano de 10 digitos lleva el 57 adelante. */
export function numeroWhatsApp(telefono: string | null | undefined): string | null {
  const digitos = String(telefono ?? "").replace(/\D/g, "")
  if (!digitos) return null
  return digitos.length === 10 ? `57${digitos}` : digitos
}

/** Menor de edad: menos de 18 años, o con tarjeta de identidad o registro civil. */
export function esMenorDeEdad(persona: { documento?: string | null; edad?: number | null }): boolean {
  if (persona.edad !== null && persona.edad !== undefined) return persona.edad < 18
  return /^(TI|RC)/i.test(String(persona.documento ?? "").trim())
}

/**
 * El enlace general de una boleta en la pagina de invitaciones
 * (talleres.gimnasioemocionalmb.com/boleta/?c=<codigo>): la pagina manda cada
 * boleta a la de su taller. Sirve para cualquier taller.
 */
export function enlaceBoleta(sitio: string, codigo: string): string {
  return `${sitio.replace(/\/+$/, "")}/boleta/?c=${codigo}`
}

/**
 * El mensaje para reenviarle a alguien su boleta por WhatsApp. Si es menor de
 * edad, el celular suele ser del papa o la mama: se habla de «la entrada de
 * <nombre>».
 */
export function mensajeBoleta(datos: {
  nombre: string
  documento?: string | null
  edad?: number | null
  taller: string
  enlace: string
}): string {
  const primerNombre = datos.nombre.trim().split(/\s+/)[0] || datos.nombre.trim()
  const saludo = esMenorDeEdad(datos)
    ? `Hola. Esta es la entrada de ${primerNombre} para ${datos.taller} 💛`
    : `Hola, ${primerNombre}. Esta es tu entrada para ${datos.taller} 💛`
  return [
    saludo,
    `Ábrela aquí: ${datos.enlace}`,
    "Ese día solo preséntala en la entrada para poder ingresar.",
    "Gimnasio Emocional Mentes Brillantes",
  ].join("\n")
}

/** El enlace de WhatsApp con el mensaje de la boleta ya escrito. Null si no hay celular. */
export function whatsappBoleta(telefono: string | null | undefined, mensaje: string): string | null {
  const numero = numeroWhatsApp(telefono)
  return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}` : null
}

const CODIGO_BOLETA = /^[0-9a-f]{32}$/i

/**
 * El codigo de la boleta (32 caracteres hexadecimales) en lo que leyo el lector
 * de QR de la puerta. Entiende la direccion que lleva el QR de la boleta
 * (https://talleres.gimnasioemocionalmb.com/entrada/<codigo>), la de la pagina
 * de llegada del ERP (/talleres/llegada/<codigo>), la pagina de la boleta
 * (/boleta/?c=<codigo> o ?boleta=<codigo>) y el codigo solo. Null si no es una
 * entrada.
 */
export function codigoDeBoleta(leido: unknown): string | null {
  if (typeof leido !== "string") return null
  const texto = leido.trim()
  if (CODIGO_BOLETA.test(texto)) return texto.toLowerCase()
  let url: URL
  try {
    url = new URL(texto)
  } catch {
    return null
  }
  const codigo =
    url.pathname.match(/\/(?:entrada|llegada)\/([0-9a-f]{32})\/?$/i)?.[1] ??
    url.searchParams.get("boleta") ??
    url.searchParams.get("c") ??
    ""
  return CODIGO_BOLETA.test(codigo) ? codigo.toLowerCase() : null
}

export function normalizarCorreo(valor: unknown): string | null {
  const correo = String(valor ?? "")
    .trim()
    .toLowerCase()
  if (!correo) return null
  if (correo.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
    throw new OperacionError("El correo no parece válido.")
  }
  return correo
}

/** "Encuentro de la Gratitud 2026" -> "encuentro-de-la-gratitud-2026" (la parte final del enlace). */
export function slugDesdeNombre(nombre: string): string {
  return String(nombre ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "")
}

export function exigirSlug(valor: unknown): string {
  const slug = String(valor ?? "").trim()
  if (!slug || slug.length > 60 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    throw new OperacionError(
      "El enlace solo puede tener letras minúsculas sin tildes, números y guiones (por ejemplo: encuentro-gratitud-2026)."
    )
  }
  return slug
}

/**
 * Fecha y hora del taller. El formulario manda la hora de Colombia sin zona
 * ("2026-11-22T09:00"): se le pone -05:00 para que el servidor (UTC) no la
 * corra 5 horas. Colombia no cambia de horario.
 */
export function normalizarFechaTaller(valor: unknown): string | null {
  const texto = String(valor ?? "").trim()
  if (!texto) return null
  let iso = texto
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) iso = `${texto}T00:00:00-05:00`
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(texto)) iso = `${texto}:00-05:00`
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(texto)) iso = `${texto}-05:00`
  if (Number.isNaN(Date.parse(iso))) throw new OperacionError("La fecha del taller no es válida.")
  return iso
}

/** Las preguntas propias del formulario, limpias. Rechaza lo que el formulario no podria mostrar. */
export function validarPreguntas(valor: unknown): PreguntaTaller[] {
  if (valor === null || valor === undefined || valor === "") return []
  if (!Array.isArray(valor)) throw new OperacionError("Las preguntas del formulario no tienen un formato válido.")
  if (valor.length > MAX_PREGUNTAS) throw new OperacionError(`Máximo ${MAX_PREGUNTAS} preguntas por taller.`)

  const usados = new Set<string>()
  return valor.map((cruda, i) => {
    const p = cruda && typeof cruda === "object" ? (cruda as Record<string, unknown>) : {}
    const numero = i + 1
    const texto = String(p.texto ?? "").trim()
    exigir(texto, `La pregunta ${numero} está vacía.`)
    if (texto.length > 300) throw new OperacionError(`La pregunta ${numero} es muy larga (máximo 300 caracteres).`)

    const tipo = TIPOS_PREGUNTA.find((t) => t === p.tipo)
    exigir(tipo, `La pregunta ${numero} no tiene un tipo de respuesta válido.`)

    let id = String(p.id ?? "").trim()
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) id = `p${numero}`
    while (usados.has(id)) id = `${id}-${numero}`
    usados.add(id)

    const pregunta: PreguntaTaller = { id, texto, tipo, obligatoria: Boolean(p.obligatoria) }
    if (tipo === "opciones") {
      const opciones = [
        ...new Set(
          (Array.isArray(p.opciones) ? p.opciones : [])
            .map((o) => String(o ?? "").trim())
            .filter(Boolean)
        ),
      ]
      if (opciones.length < 2) throw new OperacionError(`La pregunta ${numero} necesita al menos 2 opciones.`)
      if (opciones.length > MAX_OPCIONES) {
        throw new OperacionError(`La pregunta ${numero} tiene demasiadas opciones (máximo ${MAX_OPCIONES}).`)
      }
      if (opciones.some((o) => o.length > 120)) {
        throw new OperacionError(`Una opción de la pregunta ${numero} es muy larga (máximo 120 caracteres).`)
      }
      pregunta.opciones = opciones
    }
    return pregunta
  })
}

/** Las preguntas guardadas en la base; si alguna quedo mal, se ignora en vez de romper la pagina. */
export function preguntasGuardadas(valor: Json | null | undefined): PreguntaTaller[] {
  try {
    return validarPreguntas(valor)
  } catch {
    return []
  }
}

/**
 * Las respuestas de una persona, solo a las preguntas que existen. Desde la
 * invitacion se exigen las obligatorias; el equipo puede inscribir a alguien
 * sin responderlas (por ejemplo, en la puerta).
 */
export function validarRespuestas(
  preguntas: PreguntaTaller[],
  valor: unknown,
  opciones: { exigirObligatorias?: boolean } = {}
): Record<string, string> {
  const entrada = valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {}
  const salida: Record<string, string> = {}
  for (const p of preguntas) {
    const respuesta = String(entrada[p.id] ?? "").trim()
    if (!respuesta) {
      if (p.obligatoria && opciones.exigirObligatorias) throw new OperacionError(`Falta responder: «${p.texto}».`)
      continue
    }
    if (respuesta.length > 2000) throw new OperacionError(`La respuesta a «${p.texto}» es muy larga.`)
    if (p.tipo === "si_no" && respuesta !== "si" && respuesta !== "no") {
      throw new OperacionError(`La respuesta a «${p.texto}» debe ser sí o no.`)
    }
    if (p.tipo === "opciones" && !p.opciones?.includes(respuesta)) {
      throw new OperacionError(`La respuesta a «${p.texto}» no es una de las opciones.`)
    }
    salida[p.id] = respuesta
  }
  return salida
}

export type DatosTaller = {
  nombre: string
  slug?: string | null
  tipo?: string | null
  descripcion?: string | null
  fechaInicio?: string | null
  lugar?: string | null
  precio: number | string
  /** Lo que paga un niño (hasta 15 años) que va con kit; vacio si los niños pagan como todos. */
  precioNinoConKit?: number | string | null
  /** Lo que paga un niño que va sin kit (0 si es gratis); vacio si los niños pagan como todos. */
  precioNinoSinKit?: number | string | null
  cupo?: number | string | null
  estado?: string | null
  instruccionesPago?: string | null
  preguntas?: unknown
}

/** Valida un taller y devuelve la fila lista para guardar. No escribe nada. */
export function validarTaller(datos: DatosTaller) {
  const nombre = String(datos.nombre ?? "").trim()
  exigir(nombre, "El nombre del taller es obligatorio.")
  if (nombre.length > 120) throw new OperacionError("El nombre del taller es muy largo (máximo 120 caracteres).")

  const slugEscrito = String(datos.slug ?? "").trim()
  const slug = slugEscrito ? exigirSlug(slugEscrito) : slugDesdeNombre(nombre)
  exigir(slug, "Escribe un nombre con letras o números para armar el enlace.")

  const precio = Number(datos.precio)
  if (!Number.isFinite(precio) || precio < 0) throw new OperacionError("El valor del taller no puede ser negativo.")

  const precioNino = (valor: unknown, cual: string) => {
    if (valor === null || valor === undefined || String(valor).trim() === "") return null
    const numero = Number(valor)
    if (!Number.isFinite(numero) || numero < 0) throw new OperacionError(`El valor de los niños ${cual} no puede ser negativo.`)
    return numero
  }
  const precioNinoConKit = precioNino(datos.precioNinoConKit, "con kit")
  const precioNinoSinKit = precioNino(datos.precioNinoSinKit, "sin kit")
  if ((precioNinoConKit === null) !== (precioNinoSinKit === null)) {
    throw new OperacionError("Escribe los dos valores de los niños (con kit y sin kit), o déjalos los dos vacíos.")
  }

  let cupo: number | null = null
  if (datos.cupo !== null && datos.cupo !== undefined && String(datos.cupo).trim() !== "" && Number(datos.cupo) !== 0) {
    cupo = Number(datos.cupo)
    if (!Number.isInteger(cupo) || cupo < 1 || cupo > 10000) {
      throw new OperacionError("El cupo debe ser un número entero mayor a 0 (o déjalo vacío si no hay límite).")
    }
  }

  const estado: EstadoTaller = ESTADOS_TALLER.find((e) => e === datos.estado) ?? "borrador"

  return {
    nombre,
    slug,
    tipo: textoOpcional(datos.tipo, 40, "El tipo") ?? "taller",
    descripcion: textoOpcional(datos.descripcion, 4000, "La descripción"),
    fecha_inicio: normalizarFechaTaller(datos.fechaInicio),
    lugar: textoOpcional(datos.lugar, 200, "El lugar"),
    precio,
    precio_nino_con_kit: precioNinoConKit,
    precio_nino_sin_kit: precioNinoSinKit,
    cupo,
    estado,
    instrucciones_pago: textoOpcional(datos.instruccionesPago, 2000, "Cómo pagar"),
    preguntas: validarPreguntas(datos.preguntas) as unknown as Json,
  }
}

// ------------------------------------------------------------- cuentas

export type EstadoPagoTaller = "al_dia" | "abono" | "debe" | "sin_costo"

export const ETIQUETA_ESTADO_PAGO: Record<EstadoPagoTaller, string> = {
  al_dia: "Pagó todo",
  abono: "Abonó",
  debe: "Debe",
  sin_costo: "Sin costo",
}

export function estadoDePago(valorAcordado: number, pagado: number): EstadoPagoTaller {
  if (valorAcordado <= 0) return "sin_costo"
  if (pagado >= valorAcordado) return "al_dia"
  if (pagado > 0) return "abono"
  return "debe"
}

export type PagoLeido = {
  id: string
  taller_inscripcion_id: string | null
  monto: number
  metodo_pago: string
  fecha: string
  estado?: string | null
  notas?: string | null
}

export type GastoLeido = {
  id: string
  concepto: string
  monto: number
  categoria?: string | null
  metodo_pago?: string | null
  fecha: string
  estado?: string | null
  notas?: string | null
}

export type InscripcionParaResumen = Pick<InscripcionTaller, "id" | "valor_acordado" | "estado" | "asistio">

export type FilaCuentaInscripcion<T extends InscripcionParaResumen = InscripcionParaResumen> = T & {
  pagado: number
  pendiente: number
  estadoPago: EstadoPagoTaller
  pagos: PagoLeido[]
}

/**
 * Las cuentas de un taller a partir de sus inscripciones, pagos y gastos. Los
 * pagos y gastos anulados no cuentan. Una inscripcion cancelada no debe nada.
 */
export function resumirTaller<T extends InscripcionParaResumen>(datos: {
  inscripciones: T[]
  pagos: PagoLeido[]
  gastos: GastoLeido[]
}) {
  const pagosValidos = datos.pagos.filter((p) => !esAnuladoCompleto(p))
  const gastosValidos = datos.gastos.filter((g) => !esAnuladoCompleto(g))

  const pagosPorInscripcion = new Map<string, PagoLeido[]>()
  for (const pago of pagosValidos) {
    const clave = pago.taller_inscripcion_id || ""
    pagosPorInscripcion.set(clave, [...(pagosPorInscripcion.get(clave) ?? []), pago])
  }

  const filas: FilaCuentaInscripcion<T>[] = datos.inscripciones.map((inscripcion) => {
    const pagos = pagosPorInscripcion.get(inscripcion.id) ?? []
    const pagado = pagos.reduce((total, p) => total + Number(p.monto || 0), 0)
    const valor = Number(inscripcion.valor_acordado || 0)
    const cancelada = inscripcion.estado === "cancelado"
    return {
      ...inscripcion,
      pagos,
      pagado,
      pendiente: cancelada ? 0 : Math.max(0, valor - pagado),
      estadoPago: estadoDePago(valor, pagado),
    }
  })

  const activas = filas.filter((f) => f.estado !== "cancelado")
  const recaudado = pagosValidos.reduce((total, p) => total + Number(p.monto || 0), 0)
  const gastos = gastosValidos.reduce((total, g) => total + Number(g.monto || 0), 0)

  return {
    filas,
    inscritos: activas.length,
    cancelados: filas.length - activas.length,
    asistieron: activas.filter((f) => f.asistio).length,
    pagaronTodo: activas.filter((f) => f.estadoPago === "al_dia" || f.estadoPago === "sin_costo").length,
    conDeuda: activas.filter((f) => f.pendiente > 0).length,
    esperado: activas.reduce((total, f) => total + Number(f.valor_acordado || 0), 0),
    recaudado,
    porCobrar: activas.reduce((total, f) => total + f.pendiente, 0),
    gastos,
    resultado: recaudado - gastos,
    gastosValidos,
  }
}

export type ResumenTaller = ReturnType<typeof resumirTaller>

// ------------------------------------------------------------- nomina de cada taller

// Desde el 16 nov 2026 la plata de cada taller va aparte de la fundacion: lo
// recaudado menos sus gastos se reparte entre los socios activos con sus
// porcentajes, cuando el admin lo decide (al cerrar el taller, y otra vez si
// despues llegan pagos). Cada reparto se lleva solo lo que quedaba por repartir.

export type SocioNomina = { id: string; nombre: string; porcentaje: number }

export type FilaRepartoTaller = {
  socioId: string
  nombre: string
  porcentaje: number
  /** Su parte de lo que queda por repartir. */
  valor: number
  /** Lo que se le habia adelantado a cuenta de este taller y aun no se le descuenta. */
  adelantos: number
  /** Lo que se le entrega: su parte menos sus adelantos (puede quedar negativo, como en la liquidacion). */
  neto: number
}

const redondear = (n: number) => Math.round(n * 100) / 100

/**
 * Lo que toca en el proximo reparto de un taller: lo que queda por repartir
 * (recaudado - gastos - lo ya repartido) entre los socios activos, menos lo
 * que cada uno recibio adelantado a cuenta de este taller.
 */
export function calcularRepartoTaller(datos: {
  recaudado: number
  gastos: number
  repartido: number
  socios: SocioNomina[]
  /** Por socio: adelantos a cuenta de este taller que aun no se le han descontado. */
  adelantosPendientes?: Record<string, number>
}): { porRepartir: number; filas: FilaRepartoTaller[] } {
  const porRepartir = redondear(Number(datos.recaudado || 0) - Number(datos.gastos || 0) - Number(datos.repartido || 0))
  const base = Math.max(0, porRepartir)
  const filas = datos.socios.map((s) => {
    const porcentaje = Number(s.porcentaje || 0)
    const valor = redondear((base * porcentaje) / 100)
    const adelantos = redondear(Number(datos.adelantosPendientes?.[s.id] || 0))
    return { socioId: s.id, nombre: s.nombre, porcentaje, valor, adelantos, neto: redondear(valor - adelantos) }
  })
  return { porRepartir, filas }
}
