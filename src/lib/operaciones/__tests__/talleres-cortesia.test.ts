import { beforeEach, describe, expect, it, vi } from "vitest"
import { supabaseFalso } from "./supabase-falso"

// Boletas de cortesia (pedido de Sebastian del 22 nov 2026): alguien le regala la entrada a otra persona. La
// inscripcion es de quien va, quien la dio es un dato interno y nada se marca como pagado.

vi.mock("@/lib/utils/periodos", () => ({ assertFechaEditable: vi.fn(async () => null) }))
// Algunas pruebas cargan el conector del asistente la primera vez: eso puede tardar más de 5 s en un PC ocupado.
vi.setConfig({ testTimeout: 30_000 })

const { cortesiaLegible, editarInscripcion, normalizarCortesia, registrarLlegadaPorCodigo, NOMBRE_CORTESIA_POR_ASIGNAR } = await import("../talleres")
const { boletaPorCodigo, inscribirDesdeInvitacion } = await import("@/lib/integraciones/talleres-publico")

const ADMIN = { userId: "11111111-2222-3333-4444-555555555555", role: "admin" as const }
const CODIGO = "d49613c8682b4ea1bccfab034f0aa570"

const CENA = {
  id: "t-1",
  nombre: "Cena de la Gratitud 2026",
  slug: "gratitud-2026",
  tipo: "Cena",
  precio: 120000,
  precio_nino_con_kit: 60000,
  precio_nino_sin_kit: 0,
  cupo: null,
  estado: "abierto",
  fecha_inicio: "2026-12-18T23:00:00Z",
  lugar: null,
  instrucciones_pago: "La fundación te escribe por WhatsApp.",
  preguntas: [],
}

const ADULTO = { nombre: "Ana Gómez", documento: "52123456", edad: "40", telefono: "300 111 2233", autorizoDatos: true }

let base: any
beforeEach(() => {
  base = supabaseFalso({ talleres: [CENA], taller_inscripciones: [], ventas_externas: [], asistentes: [] })
})
const ultima = () => base.tablas.taller_inscripciones.at(-1)

describe("lo que llega de la invitación", () => {
  it("se queda solo con un tipo conocido; un nombre o un celular raros se descartan solos", () => {
    expect(normalizarCortesia({ tipo: "recibido", nombre: "  Pedro   Pérez ", telefono: "300 999-8877" })).toEqual({
      tipo: "recibido",
      nombre: "Pedro Pérez",
      telefono: "3009998877",
    })
    expect(normalizarCortesia({ tipo: "regalado", nombre: "P", telefono: "12" })).toEqual({ tipo: "regalado", nombre: null, telefono: null })
    expect(normalizarCortesia({ tipo: "otro", nombre: "Pedro" })).toBeNull()
    expect(normalizarCortesia("recibido")).toBeNull()
    expect(normalizarCortesia(null)).toBeNull()
  })

  it("la nota interna dice de quién es, o que no saben", () => {
    expect(cortesiaLegible({ regalo: "regalado", regalo_de: "Luz Marina", regalo_telefono: "3105556677" })).toBe(
      "Boleta de cortesía de Luz Marina (cel. 3105556677)"
    )
    expect(cortesiaLegible({ regalo: "regalado", regalo_de: "Luz Marina", regalo_telefono: "3105556677" }, { ocultarCelular: true })).toBe(
      "Boleta de cortesía de Luz Marina (cel. •••6677)"
    )
    expect(cortesiaLegible({ regalo: "recibido", regalo_de: null, regalo_telefono: null })).toBe("Boleta de cortesía (no sabe de quién)")
    expect(cortesiaLegible({ regalo: null })).toBeNull()
  })
})

describe("inscribir una boleta de cortesía desde la invitación", () => {
  it("A. «Me dieron una boleta de cortesía»: queda de quien va, con lo que paga normal, y de quién es por dentro", async () => {
    const r = await inscribirDesdeInvitacion(base, "gratitud-2026", {
      ...ADULTO,
      regalo: { tipo: "recibido", nombre: "Pedro Pérez", telefono: "300 999 8877" },
    })
    expect(r.valor).toBe(120000)
    expect(ultima()).toMatchObject({
      nombre: "Ana Gómez",
      documento: "52123456",
      valor_acordado: 120000,
      regalo: "recibido",
      regalo_de: "Pedro Pérez",
      regalo_telefono: "3009998877",
      por_asignar: false,
    })
    // nada se marca como pagado
    expect(base.tablas.ventas_externas).toHaveLength(0)
  })

  it("A sin saber de quién: es cortesía, sin nombre", async () => {
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...ADULTO, regalo: { tipo: "recibido" } })
    expect(ultima()).toMatchObject({ regalo: "recibido", regalo_de: null, regalo_telefono: null })
  })

  it("B. «Doy una boleta y sé a quién»: la inscripción es de quien va y los datos de quien la da van por dentro", async () => {
    await inscribirDesdeInvitacion(base, "gratitud-2026", {
      ...ADULTO,
      nombre: "Mateo Gómez",
      documento: "TI1029384756",
      edad: "10",
      kit: true,
      regalo: { tipo: "regalado", nombre: "Luz Marina Ríos", telefono: "3105556677" },
    })
    expect(ultima()).toMatchObject({ nombre: "Mateo Gómez", edad: 10, kit: true, valor_acordado: 60000, regalo: "regalado", regalo_de: "Luz Marina Ríos" })
  })

  it("C. «Que la fundación escoja a quién»: «Boleta de cortesía por asignar», de adulto y con kit, sin chocar con nadie", async () => {
    const cuerpo = { autorizoDatos: true, cupoPorAsignar: true, regalo: { tipo: "regalado", nombre: "Luz Marina Ríos", telefono: "3105556677" } }
    const primera = await inscribirDesdeInvitacion(base, "gratitud-2026", cuerpo)
    // la misma persona puede dar varias, una por envío
    await inscribirDesdeInvitacion(base, "gratitud-2026", cuerpo)
    expect(primera.valor).toBe(120000)
    expect(base.tablas.taller_inscripciones).toHaveLength(2)
    expect(ultima()).toMatchObject({
      nombre: NOMBRE_CORTESIA_POR_ASIGNAR,
      documento: null,
      edad: null,
      telefono: null,
      kit: true,
      valor_acordado: 120000,
      por_asignar: true,
      regalo: "regalado",
      regalo_de: "Luz Marina Ríos",
      regalo_telefono: "3105556677",
      origen: "invitacion",
    })
  })

  it("C sin el nombre de quien la da no se guarda; un regalo mal escrito no estorba una inscripción normal", async () => {
    await expect(
      inscribirDesdeInvitacion(base, "gratitud-2026", { autorizoDatos: true, cupoPorAsignar: true, regalo: { tipo: "regalado" } })
    ).rejects.toThrow(/escribe tu nombre/)
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...ADULTO, regalo: { tipo: "no-se" } })
    expect(ultima()).toMatchObject({ nombre: "Ana Gómez", regalo: null, regalo_de: null, por_asignar: false })
  })
})

describe("la boleta y la puerta", () => {
  beforeEach(() => {
    base.tablas.taller_inscripciones.push({
      id: "i-1",
      taller_id: "t-1",
      nombre: NOMBRE_CORTESIA_POR_ASIGNAR,
      documento: null,
      edad: null,
      kit: true,
      telefono: null,
      valor_acordado: 120000,
      estado: "inscrito",
      asistio: false,
      hora_llegada: null,
      codigo_boleta: CODIGO,
      comprobante_ruta: null,
      creado_en: "2026-11-22T10:00:00Z",
      regalo: "regalado",
      regalo_de: "Luz Marina Ríos",
      regalo_telefono: "3105556677",
      por_asignar: true,
    })
    base.tablas.ventas_externas.push({ id: "v-1", taller_inscripcion_id: "i-1", monto: 120000, metodo_pago: "nequi", fecha: "2026-11-22" })
  })

  it("la boleta dice que es de cortesía y si está por asignar, nunca de quién", async () => {
    const boleta = await boletaPorCodigo(base, CODIGO)
    expect(boleta).toMatchObject({ regalado: true, porAsignar: true, pendiente: 0 })
    expect(JSON.stringify(boleta)).not.toMatch(/Luz Marina|3105556677/)
  })

  it("el asistente la ve como cortesía por asignar, con el celular de quien la dio a medias", async () => {
    base.tablas.egresos = []
    base.tablas.medios_pago = []
    const { vistaTaller } = await import("@/lib/mcp/talleres-mcp")
    const vista: any = await vistaTaller(base, "gratitud-2026")
    expect(vista.inscritos[0]).toMatchObject({ cortesia: "Boleta de cortesía de Luz Marina Ríos (cel. •••6677)", por_asignar: true })
    expect(JSON.stringify(vista)).not.toMatch(/3105556677/)
  })

  it("en la puerta una boleta por asignar no deja entrar", async () => {
    await expect(registrarLlegadaPorCodigo(base, CODIGO)).rejects.toThrow(/todavía no tiene dueño/)
  })

  it("al asignarla con los datos de quien va deja de estar por asignar, el pago se queda y el valor no cambia", async () => {
    await editarInscripcion(base, ADMIN, "i-1", { nombre: "Lucía Gómez", documento: "TI1122334455", edad: "9", kit: false, telefono: "3001112233" })
    expect(base.tablas.taller_inscripciones.find((i: any) => i.id === "i-1")).toMatchObject({
      nombre: "Lucía Gómez",
      edad: 9,
      kit: false,
      valor_acordado: 120000,
      por_asignar: false,
      regalo_de: "Luz Marina Ríos",
    })
    expect(base.tablas.ventas_externas).toHaveLength(1)
    const boleta = await boletaPorCodigo(base, CODIGO)
    expect(boleta).toMatchObject({ nombre: "Lucía Gómez", regalado: true, porAsignar: false })
    expect((await registrarLlegadaPorCodigo(base, CODIGO)).nombre).toBe("Lucía Gómez")
  })
})

describe("por cuál enlace se inscribió (redes o fundación)", () => {
  it("se guarda el canal que manda la invitación, también en las cortesías; otro valor se ignora", async () => {
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...ADULTO, canal: "redes" })
    expect(ultima()).toMatchObject({ nombre: "Ana Gómez", canal: "redes" })
    await inscribirDesdeInvitacion(base, "gratitud-2026", {
      autorizoDatos: true,
      cupoPorAsignar: true,
      canal: "fundacion",
      regalo: { tipo: "regalado", nombre: "Luz Marina Ríos" },
    })
    expect(ultima()).toMatchObject({ por_asignar: true, canal: "fundacion" })
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...ADULTO, documento: "52999999", canal: "instagram" })
    expect(ultima()).toMatchObject({ documento: "52999999", canal: null })
  })

  it("la boleta lo devuelve (null en las de antes) y el asistente lo ve", async () => {
    base.tablas.egresos = []
    base.tablas.medios_pago = []
    base.tablas.taller_inscripciones.push(
      { id: "i-r", taller_id: "t-1", nombre: "De redes", valor_acordado: 120000, estado: "inscrito", asistio: false, codigo_boleta: "a".repeat(32), creado_en: "2026-11-22T10:00:00Z", canal: "redes" },
      { id: "i-v", taller_id: "t-1", nombre: "De antes", valor_acordado: 120000, estado: "inscrito", asistio: false, codigo_boleta: "b".repeat(32), creado_en: "2026-11-01T10:00:00Z" }
    )
    expect(await boletaPorCodigo(base, "a".repeat(32))).toMatchObject({ canal: "redes" })
    expect(await boletaPorCodigo(base, "b".repeat(32))).toMatchObject({ canal: null })
    const { vistaTaller } = await import("@/lib/mcp/talleres-mcp")
    const vista: any = await vistaTaller(base, "gratitud-2026")
    expect(vista.inscritos.find((i: any) => i.nombre === "De redes")).toMatchObject({ enlace: "Redes sociales" })
    expect(vista.inscritos.find((i: any) => i.nombre === "De antes").enlace).toBeUndefined()
  })
})

describe("el enlace de redes sociales, sin documento", () => {
  const REDES = { nombre: "Camila Rojas", edad: "34", telefono: "300 555 1234", correo: "Camila@Correo.com", autorizoDatos: true, canal: "redes" }

  it("se inscribe sin documento, con su correo, y paga según edad y kit", async () => {
    const r = await inscribirDesdeInvitacion(base, "gratitud-2026", REDES)
    expect(r.valor).toBe(120000)
    expect(ultima()).toMatchObject({ nombre: "Camila Rojas", documento: null, telefono: "3005551234", correo: "camila@correo.com", canal: "redes" })
    // su hija, en el mismo grupo: mismo celular y correo, otro nombre
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, nombre: "Sofía Rojas", edad: "8", kit: false })
    expect(ultima()).toMatchObject({ nombre: "Sofía Rojas", documento: null, valor_acordado: 0, kit: false })
    expect(base.tablas.taller_inscripciones).toHaveLength(2)
  })

  it("la misma persona dos veces (mismo nombre, sin tildes ni mayúsculas, y mismo celular) no entra", async () => {
    await inscribirDesdeInvitacion(base, "gratitud-2026", REDES)
    await expect(
      inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, nombre: "  camila   ROJAS ", telefono: "+57 300 555 1234" })
    ).rejects.toThrow(/ya está inscrita/)
    // otro celular: es otra persona con el mismo nombre
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, telefono: "3109998877" })
    expect(base.tablas.taller_inscripciones).toHaveLength(2)
  })

  it("el enlace de la fundación tampoco pide documento (desde el 29 nov); una invitación sin canal sí", async () => {
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, canal: "fundacion" })
    expect(ultima()).toMatchObject({ nombre: "Camila Rojas", documento: null, canal: "fundacion" })
    await expect(
      inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, nombre: "Otra Persona", canal: undefined })
    ).rejects.toThrow(/cédula es obligatoria/)
  })

  it("sin documento se enlaza a su ficha solo si coinciden el celular o el correo Y el nombre", async () => {
    base.tablas.asistentes.push(
      { id: "a-mama", nombre: "Camila Andrea Rojas Pérez", telefono: "300 555 1234", correo: null, cedula: "52000111" },
      { id: "a-tio", nombre: "Mario Rojas", telefono: null, correo: "mario@correo.com", cedula: null }
    )
    // la hija, con el celular y el correo de la mamá: no queda en la ficha de la mamá
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, nombre: "Sofía Rojas", edad: "8", kit: true })
    expect(ultima()).toMatchObject({ nombre: "Sofía Rojas", asistente_id: null })
    // la mamá, por su celular y su nombre (más corto que el de la ficha)
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, canal: "fundacion" })
    expect(ultima()).toMatchObject({ nombre: "Camila Rojas", asistente_id: "a-mama" })
    // el tío, por su correo y su nombre
    await inscribirDesdeInvitacion(base, "gratitud-2026", { ...REDES, nombre: "mario rojas", telefono: "3110000000", correo: "Mario@Correo.com" })
    expect(ultima()).toMatchObject({ asistente_id: "a-tio" })
  })

  it("nombres compatibles: todas las palabras del más corto, al menos nombre y apellido", async () => {
    const { nombresCompatibles } = await import("../talleres")
    expect(nombresCompatibles("Ana Gómez", "Ana María Gómez Ruiz")).toBe(true)
    expect(nombresCompatibles("ANA  gomez", "Ana Gómez")).toBe(true)
    expect(nombresCompatibles("Sofía Rojas", "Camila Rojas")).toBe(false)
    expect(nombresCompatibles("Camila", "Camila Rojas")).toBe(false)
  })
})
