import { z } from "zod"
import { fechaHoyBogota } from "@/lib/utils/fechas"
import { assertFechaEditable } from "@/lib/utils/periodos"
import { nombreMedio } from "@/lib/medios-pago"
import { exigirMedioPago, exigirMontoPositivo } from "@/lib/operaciones/errores"
import { CATEGORIAS_EGRESO } from "@/lib/operaciones/movimientos"
import {
  cambiarEstadoTaller,
  cancelarInscripcion,
  editarInscripcion,
  inscribirEnTaller,
  marcarAsistencia,
  registrarGastoTaller,
  registrarPagoTaller,
  totalPagado,
} from "@/lib/operaciones/talleres"
import {
  ESTADOS_TALLER,
  ETIQUETA_ESTADO_TALLER,
  NOMBRE_CORTESIA_POR_ASIGNAR,
  edadLegible,
  normalizarCorreo,
  normalizarDocumento,
  normalizarEdad,
  kitLegible,
  normalizarKit,
  normalizarTelefono,
  preguntasGuardadas,
  tienePreciosNinos,
  validarRespuestas,
  valorYKitDeInscripcion,
  type EstadoTaller,
} from "@/lib/operaciones/talleres-reglas"
import { mensajeDeError } from "@/lib/utils/errores"
import { OperacionMcpError } from "../operaciones"
import { anularRepartoTaller, prepararRepartoTaller, registrarAdelantoTaller, repartirTaller } from "@/lib/operaciones/talleres-nomina"
import { buscarSocio } from "@/lib/operaciones/administracion"
import { resolverInscripcion, resolverTaller } from "../talleres-mcp"
import { FECHA, METODO_PAGO, enmascarar, money, operacion, resolverPersona, type DefinicionOperacion } from "./comun"

// Talleres por el conector: lo mismo que la pagina de cada taller en la web y
// con los mismos permisos (talleres/actions.ts): inscribir, cobrar, marcar
// llegada y cancelar lo hacen admin y caja; los gastos y el estado del taller,
// solo el admin. Las reglas viven en lib/operaciones/talleres.ts.

const TALLER = z.string().trim().min(2).max(160).describe("Nombre del taller, su enlace o su id (herramienta talleres)")
const PERSONA_INSCRITA = z.string().trim().min(2).max(160).optional().describe("Nombre de la persona inscrita")
const INSCRIPCION_ID = z.string().guid().optional().describe("inscripcion_id (herramienta taller); evita confusiones con nombres parecidos")

/** El pago que acompaña una operacion, revisado sin escribir. */
async function revisarPago(
  admin: Parameters<typeof exigirMedioPago>[0],
  args: { monto: unknown; metodo: unknown; fecha: unknown },
  pendiente: number,
  quien: string
) {
  const monto = exigirMontoPositivo(args.monto)
  if (pendiente <= 0) throw new OperacionMcpError(`${quien} ya pagó todo el taller.`)
  if (monto > pendiente) {
    throw new OperacionMcpError(
      `El pago supera lo que falta (${money(pendiente)}). Registra solo lo que falta, o pide al admin que suba el valor a pagar.`
    )
  }
  const metodoPago = await exigirMedioPago(admin, args.metodo || "efectivo")
  const fecha = String(args.fecha || fechaHoyBogota())
  const error = await assertFechaEditable(admin, fecha, "Registrar el pago")
  if (error) throw new OperacionMcpError(error)
  return { monto, metodoPago, fecha }
}

export const OPERACIONES_TALLERES: DefinicionOperacion[] = [
  operacion({
    nombre: "inscripcion_taller",
    titulo: "Inscribir a alguien en un taller",
    descripcion:
      "Inscribe a una persona en un taller, como el formulario de la web (antes del taller o en la puerta). Puede traer " +
      "el primer pago en el mismo paso. El valor a pagar es el del taller; solo el admin puede poner otro (descuento o cortesia). " +
      "Si el taller tiene preguntas propias, sus ids salen de la herramienta taller.",
    roles: ["admin", "caja"],
    riesgo: "crear",
    schema: {
      taller: TALLER,
      nombre: z.string().trim().min(2).max(120),
      cedula: z.string().trim().max(30).optional().describe("Cedula, o TI y el numero si es una tarjeta de identidad"),
      edad: z.coerce.number().int().min(0).max(120).optional().describe("Anos cumplidos"),
      kit: z.boolean().optional().describe("true si va con el kit del taller, false si va sin kit"),
      celular: z.string().trim().max(30).optional(),
      correo: z.string().trim().max(160).optional(),
      valor_acordado: z.coerce.number().min(0).max(100_000_000).optional().describe("Solo admin: lo que pagara si no es el precio del taller"),
      persona_erp: z.string().trim().max(160).optional().describe("Si ya esta en el ERP, su nombre o codigo, para enlazarla"),
      llego: z.boolean().optional().describe("true si se inscribe en la puerta y ya llego"),
      respuestas: z.record(z.string(), z.string().max(2000)).optional().describe("Respuestas a las preguntas del taller: { id_pregunta: respuesta }"),
      pago_monto: z.coerce.number().positive().max(100_000_000).optional().describe("Lo que paga ya, si paga algo"),
      pago_metodo: METODO_PAGO.optional().describe("Cuenta del pago; por defecto efectivo"),
      pago_fecha: FECHA.optional(),
      notas: z.string().trim().max(1000).optional(),
    },
    previsualizar: async (admin, actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      if (taller.estado === "cancelado") throw new OperacionMcpError("Este taller está cancelado.")

      const documento = normalizarDocumento(args.cedula)
      const edad = normalizarEdad(args.edad)
      const kitPedido = normalizarKit(args.kit)
      const telefono = normalizarTelefono(args.celular)
      const correo = normalizarCorreo(args.correo)
      const respuestas = validarRespuestas(preguntasGuardadas(taller.preguntas), args.respuestas ?? {})

      if (documento) {
        const { data: repetidas } = await admin
          .from("taller_inscripciones")
          .select("nombre")
          .eq("taller_id", taller.id)
          .eq("documento", documento)
          .neq("estado", "cancelado")
        if ((repetidas ?? []).length > 0) {
          throw new OperacionMcpError(`Esa cédula ya está inscrita en este taller (${repetidas![0].nombre}).`)
        }
      }

      // Lo del taller (desde los 16 el valor normal y con kit; un niño, segun el kit), como en la web.
      const precio = Number(taller.precio || 0)
      const { valor: valorDelTaller, kit } = valorYKitDeInscripcion(taller, { documento, edad, kit: kitPedido })
      let valorAcordado = valorDelTaller
      if (args.valor_acordado !== undefined && Number(args.valor_acordado) !== valorDelTaller) {
        if (actor.role !== "admin") throw new OperacionMcpError("Solo el administrador puede cambiar el valor a pagar.")
        valorAcordado = Number(args.valor_acordado)
      }

      const enlazada = args.persona_erp ? await resolverPersona(admin, args.persona_erp) : null
      const pago =
        args.pago_monto !== undefined
          ? await revisarPago(admin, { monto: args.pago_monto, metodo: args.pago_metodo, fecha: args.pago_fecha }, valorAcordado, args.nombre)
          : null

      const { count } = await admin
        .from("taller_inscripciones")
        .select("id", { count: "exact", head: true })
        .eq("taller_id", taller.id)
        .neq("estado", "cancelado")
      const lleno = taller.cupo !== null && (count ?? 0) >= taller.cupo

      const datos = {
        tallerId: taller.id,
        tallerNombre: taller.nombre,
        nombre: args.nombre,
        documento,
        edad,
        kit,
        telefono,
        correo,
        respuestas,
        valorAcordado,
        asistenteId: enlazada?.id ?? null,
        llego: Boolean(args.llego),
        notas: args.notas ?? null,
        pago,
      }
      return {
        datos,
        resumen:
          `Inscribir a ${args.nombre} en «${taller.nombre}» (a pagar ${money(valorAcordado)})` +
          (pago ? ` con un pago de ${money(pago.monto)} por ${nombreMedio(pago.metodoPago)}` : ""),
        detalle: {
          taller: taller.nombre,
          nombre: args.nombre,
          identificacion: documento ? enmascarar(documento) : null,
          edad,
          kit: kitLegible(kit) || null,
          contacto_movil: telefono ? enmascarar(telefono) : null,
          contacto_mail: correo ? enmascarar(correo) : null,
          valor_a_pagar: valorAcordado,
          enlazada_con: enlazada ? `${enlazada.nombre} (codigo ${enlazada.codigo})` : null,
          ya_llego: Boolean(args.llego),
          pago: pago ? { monto: pago.monto, cuenta: nombreMedio(pago.metodoPago), fecha: pago.fecha } : null,
          notas: args.notas ?? null,
        },
        avisos: [
          lleno ? `OJO: el taller ya tiene ${count} inscritos y su cupo es ${taller.cupo}.` : null,
          taller.estado !== "abierto" ? `El taller está «${ETIQUETA_ESTADO_TALLER[taller.estado as EstadoTaller] ?? taller.estado}».` : null,
          valorDelTaller !== precio ? `Va como niño ${kitLegible(kit).toLowerCase()}: paga ${money(valorDelTaller)}.` : null,
          valorAcordado !== valorDelTaller ? `Paga ${money(valorAcordado)} en vez de lo del taller (${money(valorDelTaller)}).` : null,
        ],
      }
    },
    ejecutar: async (admin, actor, d) => {
      const erp = { userId: actor.userId, role: actor.role }
      const inscrita = await inscribirEnTaller(admin, erp, {
        tallerId: d.tallerId,
        nombre: d.nombre,
        documento: d.documento,
        edad: d.edad,
        kit: d.kit,
        telefono: d.telefono,
        correo: d.correo,
        respuestas: d.respuestas,
        valorAcordado: d.valorAcordado,
        asistenteId: d.asistenteId,
        origen: d.llego ? "puerta" : "manual",
        asistio: d.llego,
        notas: d.notas,
      })
      const resultado: Record<string, unknown> = {
        inscripcion_id: inscrita.id,
        boleta: inscrita.codigoBoleta,
        taller: d.tallerNombre,
        valor_a_pagar: inscrita.valorAcordado,
      }
      if (!d.pago) return resultado
      // Igual que en la web: si el pago falla, la inscripcion ya quedo y se avisa.
      try {
        const venta = await registrarPagoTaller(admin, erp, {
          inscripcionId: inscrita.id,
          monto: d.pago.monto,
          metodoPago: d.pago.metodoPago,
          fecha: d.pago.fecha,
        })
        return { ...resultado, pago_registrado: d.pago.monto, falta: venta.pendienteDespues }
      } catch (e) {
        return { ...resultado, pago_registrado: 0, aviso: `La inscripción quedó, pero el pago no se registró: ${mensajeDeError(e, "error desconocido")}` }
      }
    },
  }),

  operacion({
    nombre: "pago_taller",
    titulo: "Registrar un pago o abono de un taller",
    descripcion:
      "Registra lo que pago una persona inscrita en un taller (todo o un abono). Entra como venta externa del periodo, " +
      "como en la web. No se acepta mas de lo que le falta.",
    roles: ["admin", "caja"],
    riesgo: "crear",
    schema: {
      taller: TALLER,
      persona: PERSONA_INSCRITA,
      inscripcion_id: INSCRIPCION_ID,
      monto: z.coerce.number().positive().max(100_000_000),
      metodo_pago: METODO_PAGO,
      fecha: FECHA.optional(),
      notas: z.string().trim().max(300).optional(),
    },
    previsualizar: async (admin, _actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      const inscrita = await resolverInscripcion(admin, taller.id, { inscripcionId: args.inscripcion_id, persona: args.persona })
      if (inscrita.estado === "cancelado") throw new OperacionMcpError("Esa inscripción está cancelada.")
      const pagado = await totalPagado(admin, inscrita.id)
      const pendiente = Math.max(0, Number(inscrita.valor_acordado || 0) - pagado)
      const pago = await revisarPago(admin, { monto: args.monto, metodo: args.metodo_pago, fecha: args.fecha }, pendiente, inscrita.nombre)
      const datos = { inscripcionId: inscrita.id, ...pago, notas: args.notas ?? null }
      return {
        datos,
        resumen: `Registrar ${money(pago.monto)} de ${inscrita.nombre} para «${taller.nombre}» por ${nombreMedio(pago.metodoPago)}`,
        detalle: {
          taller: taller.nombre,
          persona: inscrita.nombre,
          valor_a_pagar: Number(inscrita.valor_acordado),
          ya_pagado: pagado,
          este_pago: pago.monto,
          queda_debiendo: pendiente - pago.monto,
          cuenta: nombreMedio(pago.metodoPago),
          fecha: pago.fecha,
          notas: datos.notas,
        },
      }
    },
    ejecutar: async (admin, actor, d) => {
      const venta = await registrarPagoTaller(admin, { userId: actor.userId, role: actor.role }, d)
      return { venta_externa_id: venta.id, pagado: venta.pagadoDespues, falta: venta.pendienteDespues }
    },
  }),

  operacion({
    nombre: "gasto_taller",
    titulo: "Registrar un gasto de un taller",
    descripcion:
      "Registra un gasto del taller (refrigerios, materiales, el pago a un tallerista externo...). Es un egreso de la " +
      "fundacion marcado con el taller, como en la web.",
    roles: ["admin"],
    riesgo: "crear",
    schema: {
      taller: TALLER,
      concepto: z.string().trim().min(2).max(200).describe("En que se gasto"),
      monto: z.coerce.number().positive().max(100_000_000),
      categoria: z.enum(CATEGORIAS_EGRESO).optional().describe("Por defecto Otros"),
      metodo_pago: METODO_PAGO,
      fecha: FECHA.optional(),
      notas: z.string().trim().max(300).optional(),
    },
    previsualizar: async (admin, _actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      const monto = exigirMontoPositivo(args.monto)
      const metodoPago = await exigirMedioPago(admin, args.metodo_pago)
      const fecha = String(args.fecha || fechaHoyBogota())
      const error = await assertFechaEditable(admin, fecha, "Registrar el gasto")
      if (error) throw new OperacionMcpError(error)
      const datos = {
        tallerId: taller.id,
        concepto: args.concepto,
        monto,
        categoria: args.categoria ?? "Otros",
        metodoPago,
        fecha,
        notas: args.notas ?? null,
      }
      return {
        datos,
        resumen: `Registrar gasto de «${taller.nombre}»: ${args.concepto} por ${money(monto)} (${nombreMedio(metodoPago)})`,
        detalle: {
          taller: taller.nombre,
          concepto: `${taller.nombre} · ${args.concepto}`,
          monto,
          categoria: datos.categoria,
          cuenta: nombreMedio(metodoPago),
          fecha,
          notas: datos.notas,
        },
      }
    },
    ejecutar: async (admin, actor, d) => {
      const r = await registrarGastoTaller(admin, { userId: actor.userId, role: actor.role }, d)
      return { egreso_id: r.id, monto: r.monto, concepto: r.concepto }
    },
  }),

  operacion({
    nombre: "llegada_taller",
    titulo: "Marcar quien llego a un taller",
    descripcion: "Marca que una persona inscrita llego al taller (o lo desmarca con llego=false). No toca plata.",
    roles: ["admin", "caja"],
    riesgo: "editar",
    schema: {
      taller: TALLER,
      persona: PERSONA_INSCRITA,
      inscripcion_id: INSCRIPCION_ID,
      llego: z.boolean().optional().describe("Por defecto true"),
    },
    previsualizar: async (admin, _actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      const inscrita = await resolverInscripcion(admin, taller.id, { inscripcionId: args.inscripcion_id, persona: args.persona })
      if (inscrita.estado === "cancelado") throw new OperacionMcpError("Esa inscripción está cancelada.")
      const llego = args.llego ?? true
      if (inscrita.asistio === llego) {
        throw new OperacionMcpError(`${inscrita.nombre} ya está marcada como que ${llego ? "llegó" : "no llegó"}.`)
      }
      return {
        datos: { inscripcionId: inscrita.id, llego },
        resumen: `${llego ? "Marcar que llegó" : "Quitar la llegada de"} ${inscrita.nombre} a «${taller.nombre}»`,
        detalle: { taller: taller.nombre, persona: inscrita.nombre, llego },
      }
    },
    ejecutar: async (admin, _actor, d) => {
      const r = await marcarAsistencia(admin, d.inscripcionId, d.llego)
      return { inscripcion_id: r.id, llego: r.asistio }
    },
  }),

  operacion({
    nombre: "estado_taller",
    titulo: "Cambiar el estado de un taller",
    descripcion:
      "Abre o cierra las inscripciones de un taller, o lo marca como realizado, cancelado o en borrador. " +
      "Abierto = la invitacion publica deja inscribirse.",
    roles: ["admin"],
    riesgo: "editar",
    schema: {
      taller: TALLER,
      estado: z.enum(ESTADOS_TALLER),
    },
    previsualizar: async (admin, _actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      if (taller.estado === args.estado) {
        throw new OperacionMcpError(`El taller ya está «${ETIQUETA_ESTADO_TALLER[args.estado]}».`)
      }
      const antes = ETIQUETA_ESTADO_TALLER[taller.estado as EstadoTaller] ?? taller.estado
      return {
        datos: { tallerId: taller.id, estado: args.estado },
        resumen: `Pasar «${taller.nombre}» de «${antes}» a «${ETIQUETA_ESTADO_TALLER[args.estado]}»`,
        detalle: { taller: taller.nombre, antes, despues: ETIQUETA_ESTADO_TALLER[args.estado] },
        avisos: [
          args.estado === "abierto" ? "La invitación queda abierta: cualquiera con el enlace se puede inscribir." : null,
          taller.estado === "abierto" ? "La invitación deja de recibir inscripciones." : null,
        ],
      }
    },
    ejecutar: async (admin, _actor, d) => {
      const r = await cambiarEstadoTaller(admin, d.tallerId, d.estado)
      return { taller_id: r.id, estado: ETIQUETA_ESTADO_TALLER[r.estado as EstadoTaller] }
    },
  }),

  operacion({
    nombre: "cancelar_inscripcion_taller",
    titulo: "Cancelar la inscripcion de alguien a un taller",
    descripcion:
      "Cancela la inscripcion de alguien que no va a ir (deja de deber). Si ya pago algo no se deja: o se le devolvio " +
      "la plata (y el admin anula primero ese pago) o se queda inscrita como que no llego.",
    roles: ["admin", "caja"],
    // No es "destructiva" (eso es solo del admin): la inscripcion no se borra,
    // queda cancelada con su rastro, y no se deja si ya pago algo.
    riesgo: "editar",
    schema: {
      taller: TALLER,
      persona: PERSONA_INSCRITA,
      inscripcion_id: INSCRIPCION_ID,
      motivo: z.string().trim().max(300).optional(),
    },
    previsualizar: async (admin, _actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      const inscrita = await resolverInscripcion(admin, taller.id, { inscripcionId: args.inscripcion_id, persona: args.persona })
      if (inscrita.estado === "cancelado") throw new OperacionMcpError("Esa inscripción ya está cancelada.")
      const pagado = await totalPagado(admin, inscrita.id)
      if (pagado > 0) {
        throw new OperacionMcpError(
          `${inscrita.nombre} ya pagó ${money(pagado)}. Si se le devolvió la plata, el admin anula primero ese pago; si no, déjala inscrita.`
        )
      }
      return {
        datos: { inscripcionId: inscrita.id, motivo: args.motivo ?? null },
        resumen: `Cancelar la inscripción de ${inscrita.nombre} a «${taller.nombre}»`,
        detalle: { taller: taller.nombre, persona: inscrita.nombre, debia: Number(inscrita.valor_acordado), motivo: args.motivo ?? null },
        avisos: ["Deja de contar en lo que se espera recoger del taller."],
      }
    },
    ejecutar: async (admin, actor, d) => {
      const r = await cancelarInscripcion(admin, { userId: actor.userId, role: actor.role }, d.inscripcionId, d.motivo)
      return { inscripcion_id: r.id, cancelada: true }
    },
  }),
  operacion({
    nombre: "editar_inscripcion_taller",
    titulo: "Cambiar los datos de una inscripcion a un taller",
    descripcion:
      "Cambia los datos de una inscripcion: nombre, cedula o tarjeta de identidad, edad, kit, celular, correo, notas o " +
      "a quien del ERP esta enlazada. Sirve para corregir un dato, para pasar un cupo regalado (ya pagado) a otra " +
      "persona, o para asignar una «Boleta de cortesía por asignar» (pon nombre, cedula, edad, kit y celular de quien " +
      "va; al ponerle nombre deja de estar por asignar y su valor no cambia): los pagos se quedan en la inscripcion. " +
      "Manda solo los campos que cambian. Si el taller cobra distinto " +
      "a los niños, el valor a pagar se ajusta solo al cambiar edad, documento o kit; un valor a mano (descuento o " +
      "cortesia) solo lo pone el admin.",
    roles: ["admin", "caja"],
    // Como en la web (editarInscripcionAction): admin y caja cambian datos; el valor a mano, solo el admin.
    riesgo: "editar",
    schema: {
      taller: TALLER,
      persona: PERSONA_INSCRITA,
      inscripcion_id: INSCRIPCION_ID,
      nombre: z.string().trim().min(2).max(120).optional().describe("Nombre completo nuevo"),
      cedula: z.string().trim().max(30).optional().describe("Cedula, o TI/RC y el numero; vacio para quitarla"),
      edad: z.coerce.number().int().min(0).max(120).optional().describe("Anos cumplidos"),
      kit: z.boolean().optional().describe("true: con kit; false: sin kit"),
      celular: z.string().trim().max(30).optional().describe("Vacio para quitarlo"),
      correo: z.string().trim().max(160).optional().describe("Vacio para quitarlo"),
      notas: z.string().trim().max(1000).optional().describe("Reemplaza las notas; vacio para borrarlas"),
      persona_erp: z
        .string()
        .trim()
        .min(2)
        .max(160)
        .optional()
        .describe("Su nombre o codigo en el ERP para enlazarla, o «ninguna» para quitar el enlace (si el cupo paso a otra persona)"),
      valor_acordado: z.coerce.number().min(0).max(100_000_000).optional().describe("Solo admin: lo que pagara (descuento o cortesia)"),
    },
    previsualizar: async (admin, actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      const buscada = await resolverInscripcion(admin, taller.id, { inscripcionId: args.inscripcion_id, persona: args.persona })
      const { data: actual, error } = await admin
        .from("taller_inscripciones")
        .select("id, nombre, documento, edad, kit, telefono, correo, notas, asistente_id, valor_acordado, estado, por_asignar")
        .eq("id", buscada.id)
        .single()
      if (error || !actual) throw new OperacionMcpError("No se pudo leer la inscripción.")
      if (actual.estado === "cancelado") throw new OperacionMcpError("Esa inscripción está cancelada.")
      if (args.valor_acordado !== undefined && actor.role !== "admin") {
        throw new OperacionMcpError("Solo el administrador puede cambiar el valor a pagar.")
      }

      // Lo que cambia, ya limpio (asi el borrador muestra exactamente lo que quedaria guardado).
      const cambios: {
        nombre?: string
        documento?: string | null
        edad?: number | null
        kit?: boolean | null
        telefono?: string | null
        correo?: string | null
        notas?: string | null
        asistenteId?: string | null
        valorAcordado?: number
      } = {}
      if (args.nombre !== undefined && args.nombre !== actual.nombre) cambios.nombre = args.nombre
      if (args.cedula !== undefined) {
        const documento = normalizarDocumento(args.cedula)
        if (documento !== actual.documento) cambios.documento = documento
      }
      if (args.edad !== undefined) {
        const edad = normalizarEdad(args.edad)
        if (edad !== actual.edad) cambios.edad = edad
      }
      if (args.kit !== undefined && args.kit !== actual.kit) cambios.kit = args.kit
      if (args.celular !== undefined) {
        const telefono = normalizarTelefono(args.celular)
        if (telefono !== actual.telefono) cambios.telefono = telefono
      }
      if (args.correo !== undefined) {
        const correo = normalizarCorreo(args.correo)
        if (correo !== actual.correo) cambios.correo = correo
      }
      if (args.notas !== undefined && (args.notas || null) !== actual.notas) cambios.notas = args.notas || null
      let enlazadaCon: string | null = null
      if (args.persona_erp !== undefined) {
        if (/^ningun[oa]?$/i.test(args.persona_erp)) {
          if (actual.asistente_id) cambios.asistenteId = null
        } else {
          const enlazada = await resolverPersona(admin, args.persona_erp)
          enlazadaCon = `${enlazada.nombre} (codigo ${enlazada.codigo})`
          if (enlazada.id !== actual.asistente_id) cambios.asistenteId = enlazada.id
        }
      }
      const valorAntes = Number(actual.valor_acordado)
      if (args.valor_acordado !== undefined && Number(args.valor_acordado) !== valorAntes) cambios.valorAcordado = Number(args.valor_acordado)
      if (Object.keys(cambios).length === 0) throw new OperacionMcpError("No hay nada que cambiar: esos datos ya son los que tiene.")

      if (cambios.documento) {
        const { data: repetidas } = await admin
          .from("taller_inscripciones")
          .select("id, nombre")
          .eq("taller_id", taller.id)
          .eq("documento", cambios.documento)
          .neq("estado", "cancelado")
        const otra = (repetidas ?? []).find((r) => r.id !== actual.id)
        if (otra) throw new OperacionMcpError(`Esa cédula ya está inscrita en este taller (${otra.nombre}).`)
      }

      // El valor que quedaria: a mano (admin), o el de la regla de los niños si cambia edad, documento o kit.
      const despues = {
        documento: cambios.documento !== undefined ? cambios.documento : actual.documento,
        edad: cambios.edad !== undefined ? cambios.edad : actual.edad,
        kit: cambios.kit !== undefined ? cambios.kit : actual.kit,
      }
      let valorDespues = cambios.valorAcordado ?? valorAntes
      let kitDespues = despues.kit
      const tocaRegla = despues.documento !== actual.documento || despues.edad !== actual.edad || despues.kit !== actual.kit
      // Al asignar una boleta de cortesia su valor no cambia (ya la pagaron como la de un adulto), igual que en la web.
      if (tocaRegla && !actual.por_asignar && tienePreciosNinos(taller)) {
        const regla = valorYKitDeInscripcion(taller, despues)
        kitDespues = regla.kit
        if (cambios.valorAcordado === undefined) valorDespues = regla.valor
      }
      const pagado = await totalPagado(admin, actual.id)
      if (valorDespues < pagado) {
        throw new OperacionMcpError(
          `Ya pagó ${money(pagado)}: el valor a pagar no puede quedar en ${money(valorDespues)}. Si se le devolvió plata, el admin anula primero ese pago.`
        )
      }

      const nombreDespues = cambios.nombre ?? actual.nombre
      const visible = (v: {
        nombre: string
        documento: string | null
        edad: number | null
        kit: boolean | null
        telefono: string | null
        correo: string | null
      }) => ({
        nombre: v.nombre,
        identificacion: v.documento ? enmascarar(v.documento) : null,
        edad: edadLegible(v.edad) || null,
        kit: kitLegible(v.kit) || null,
        contacto_movil: v.telefono ? enmascarar(v.telefono) : null,
        contacto_mail: v.correo ? enmascarar(v.correo) : null,
      })
      const antes = visible(actual)
      const luego = visible({
        nombre: nombreDespues,
        documento: despues.documento,
        edad: despues.edad,
        kit: kitDespues,
        telefono: cambios.telefono !== undefined ? cambios.telefono : actual.telefono,
        correo: cambios.correo !== undefined ? cambios.correo : actual.correo,
      })
      const cambiaron = (Object.keys(antes) as Array<keyof typeof antes>).filter((k) => antes[k] !== luego[k])

      return {
        datos: { inscripcionId: actual.id, cambios },
        resumen:
          nombreDespues !== actual.nombre
            ? `Pasar la inscripción de ${actual.nombre} a ${nombreDespues} en «${taller.nombre}» (los pagos se quedan)`
            : `Cambiar los datos de ${actual.nombre} en «${taller.nombre}»`,
        detalle: {
          taller: taller.nombre,
          inscripcion_id: actual.id,
          antes: Object.fromEntries(cambiaron.map((k) => [k, antes[k]])),
          despues: Object.fromEntries(cambiaron.map((k) => [k, luego[k]])),
          ya_pago: pagado,
          valor_a_pagar: valorDespues !== valorAntes ? { antes: valorAntes, despues: valorDespues } : valorAntes,
          falta_despues: Math.max(0, valorDespues - pagado),
          cambia_comentario_interno: cambios.notas !== undefined,
          enlace_erp:
            cambios.asistenteId === null ? "se quita" : enlazadaCon ? `queda enlazada a ${enlazadaCon}` : actual.asistente_id ? "sigue igual" : null,
        },
        avisos: [
          `Los pagos se quedan en esta inscripción${pagado > 0 ? ` (ya pagó ${money(pagado)})` : ""}: es el mismo cupo con otros datos. La boleta y su QR no cambian.`,
          valorDespues !== valorAntes ? `El valor a pagar pasa de ${money(valorAntes)} a ${money(valorDespues)}.` : null,
          actual.por_asignar && cambios.nombre !== undefined && cambios.nombre !== NOMBRE_CORTESIA_POR_ASIGNAR
            ? `La boleta de cortesía queda asignada a ${cambios.nombre}: ya no sale como «por asignar».`
            : null,
          cambios.nombre !== undefined && actual.asistente_id && args.persona_erp === undefined
            ? "Sigue enlazada a la ficha del ERP de antes. Si el cupo pasó a otra persona, vuelve a preparar con persona_erp: «ninguna» (o el nombre de la nueva)."
            : null,
        ],
      }
    },
    ejecutar: async (admin, actor, d) => {
      await editarInscripcion(admin, { userId: actor.userId, role: actor.role }, d.inscripcionId, d.cambios)
      const { data } = await admin
        .from("taller_inscripciones")
        .select("id, nombre, edad, kit, valor_acordado")
        .eq("id", d.inscripcionId)
        .single()
      return {
        inscripcion_id: d.inscripcionId,
        nombre: data?.nombre ?? null,
        edad: edadLegible(data?.edad) || null,
        kit: kitLegible(data?.kit) || null,
        valor_a_pagar: data ? Number(data.valor_acordado) : null,
      }
    },
  }),
  // ---------------------------------------------------------- nomina de cada taller (solo admin)
  operacion({
    nombre: "repartir_taller",
    titulo: "Repartir entre los socios la plata de un taller",
    descripcion:
      "La plata de cada taller va aparte de la fundacion (no entra a la liquidacion). Reparte lo que queda por repartir " +
      "(recaudado - gastos - lo ya repartido) entre los socios activos con sus porcentajes, menos lo que cada uno recibio " +
      "adelantado a cuenta de ese taller. Solo se anota: la plata se entrega por fuera. Se puede repartir otra vez si " +
      "despues llegan pagos (reparte solo lo nuevo).",
    roles: ["admin"],
    riesgo: "crear",
    schema: {
      taller: TALLER,
      fecha: FECHA.optional().describe("Fecha del reparto; por defecto hoy"),
      notas: z.string().trim().max(500).optional(),
    },
    previsualizar: async (admin, _actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      const { nomina, fecha, filas } = await prepararRepartoTaller(admin, taller.id, { fecha: args.fecha })
      return {
        datos: { tallerId: taller.id, fecha, notas: args.notas ?? null, porRepartir: nomina.porRepartir },
        resumen: `Repartir ${money(nomina.porRepartir)} de «${taller.nombre}»: ${filas.map((f) => `${f.nombre} ${money(f.neto)}`).join(", ")}`,
        detalle: {
          taller: taller.nombre,
          fecha,
          recaudado: nomina.recaudado,
          gastos: nomina.gastos,
          ya_repartido: nomina.repartido,
          se_reparte: nomina.porRepartir,
          socios: filas.map((f) => ({ socio: f.nombre, porcentaje: f.porcentaje, su_parte: f.valor, adelantos: f.adelantos, a_entregar: f.neto })),
        },
        avisos: [
          "Solo se anota lo que le toca a cada socio: la plata se entrega por fuera. Si fue un error, se puede anular.",
          nomina.porCobrar > 0
            ? `Todavía faltan ${money(nomina.porCobrar)} por cobrar en este taller: cuando lleguen, quedarán por repartir.`
            : null,
          taller.estado === "abierto" ? "El taller sigue con inscripciones abiertas." : null,
        ],
      }
    },
    ejecutar: async (admin, actor, d) => {
      const r = await repartirTaller(admin, { userId: actor.userId, role: actor.role }, d.tallerId, { fecha: d.fecha, notas: d.notas })
      const socios = r.filas.map((f) => ({ socio: f.nombre, a_entregar: f.neto }))
      // Si entre el borrador y la confirmacion llego un pago, se reparte lo de ese momento y se avisa.
      return Math.abs(r.utilidad - Number(d.porRepartir)) > 0.005
        ? { reparto_id: r.id, repartido: r.utilidad, socios, aviso: `Mientras tanto cambiaron las cuentas: se repartió ${money(r.utilidad)}.` }
        : { reparto_id: r.id, repartido: r.utilidad, socios }
    },
  }),
  operacion({
    nombre: "anular_reparto_taller",
    titulo: "Anular un reparto de un taller",
    descripcion:
      "Anula un reparto equivocado de la nomina de un taller: lo repartido vuelve a quedar por repartir y los adelantos que " +
      "descontaba vuelven a quedar pendientes. No se borra: queda anulado con su motivo y en la auditoria.",
    roles: ["admin"],
    riesgo: "destructiva",
    schema: {
      reparto_id: z.string().guid().describe("reparto_id (herramienta taller, en nomina.repartos)"),
      motivo: z.string().trim().min(3).max(300),
    },
    previsualizar: async (admin, _actor, args) => {
      const { data: reparto } = await admin
        .from("talleres_repartos")
        .select("id, taller_id, fecha, utilidad, estado")
        .eq("id", args.reparto_id)
        .maybeSingle()
      if (!reparto) throw new OperacionMcpError("Ese reparto no existe.")
      if (reparto.estado === "anulado") throw new OperacionMcpError("Ese reparto ya está anulado.")
      const { data: taller } = await admin.from("talleres").select("nombre").eq("id", reparto.taller_id).maybeSingle()
      if (!taller) throw new OperacionMcpError("No encontré el taller de ese reparto.")
      return {
        datos: { repartoId: reparto.id, motivo: args.motivo },
        resumen: `Anular el reparto de ${money(Number(reparto.utilidad))} del ${reparto.fecha} en «${taller.nombre}»`,
        detalle: { taller: taller.nombre, fecha: reparto.fecha, repartido: Number(reparto.utilidad), motivo: args.motivo },
        avisos: ["Lo repartido vuelve a quedar por repartir y los adelantos que descontaba vuelven a quedar pendientes."],
      }
    },
    ejecutar: async (admin, actor, d) => {
      const r = await anularRepartoTaller(admin, { userId: actor.userId, role: actor.role }, d.repartoId, d.motivo)
      return { reparto_id: r.id, anulado: true, vuelve_a_quedar_por_repartir: r.utilidad }
    },
  }),
  operacion({
    nombre: "adelanto_taller",
    titulo: "Dar un adelanto a un socio a cuenta de un taller",
    descripcion:
      "Plata que se le entrega a un socio a cuenta de lo que le tocara de un taller. Sale de una cuenta de la fundacion y se " +
      "le descuenta en el proximo reparto de ESE taller (no en la liquidacion de la fundacion). Para un adelanto a cuenta de " +
      "la liquidacion de la fundacion usa preparar_adelanto_socio. El socio va por su nombre en el ERP (Yudy es Alexandra Ortega).",
    roles: ["admin"],
    riesgo: "crear",
    schema: {
      taller: TALLER,
      socio: z.string().trim().min(2).max(160),
      monto: z.coerce.number().positive().max(100_000_000),
      fecha: FECHA.optional(),
      metodo_pago: METODO_PAGO.optional().describe("De que cuenta sale; por defecto efectivo"),
      notas: z.string().trim().max(300).optional(),
    },
    previsualizar: async (admin, _actor, args) => {
      const taller = await resolverTaller(admin, args.taller)
      const socio = await buscarSocio(admin, args.socio)
      if (!socio.activo) throw new OperacionMcpError(`${socio.nombre} no está activo como socio.`)
      const monto = exigirMontoPositivo(args.monto)
      const metodoPago = await exigirMedioPago(admin, args.metodo_pago || "efectivo")
      const fecha = String(args.fecha || fechaHoyBogota())
      return {
        datos: { tallerId: taller.id, socioId: socio.id, monto, fecha, metodoPago, notas: args.notas ?? null },
        resumen: `Adelanto de ${money(monto)} a ${socio.nombre} a cuenta de «${taller.nombre}» (sale de ${nombreMedio(metodoPago)})`,
        detalle: { taller: taller.nombre, socio: socio.nombre, monto, fecha, cuenta: nombreMedio(metodoPago) },
        avisos: ["Se le descuenta en el próximo reparto de este taller, no en la liquidación de la fundación."],
      }
    },
    ejecutar: async (admin, actor, d) => {
      const r = await registrarAdelantoTaller(admin, { userId: actor.userId, role: actor.role }, d)
      return { adelanto_id: r.id, monto: r.monto, socio: r.socio, taller: r.taller }
    },
  }),
]
