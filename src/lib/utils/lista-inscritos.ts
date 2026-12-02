// La lista de inscritos de un taller para mandarle al equipo (pedido de Sebastian del 2 dic 2026): en orden
// alfabetico, con la fecha en que se inscribio cada uno y si ya tiene ficha en el ERP, para saber a quien le falta.

export type InscritoParaLista = {
  nombre: string
  creado_en: string
  edad: number | null
  estado: string
  asistente_id: string | null
  por_asignar?: boolean | null
}

export type FichaEnLista = 'tiene' | 'falta' | 'por_asignar'

export type FilaLista = { numero: number; nombre: string; fecha: string; edad: number | null; ficha: FichaEnLista }

const ORDEN = new Intl.Collator('es', { sensitivity: 'base', ignorePunctuation: true })

/** '2026-11-18T15:04:00Z' → '18 nov 2026', en hora de Colombia (de noche no se corre al dia siguiente). */
export function fechaInscripcion(instante: string): string {
  const d = new Date(instante)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', year: 'numeric' })
    .format(d)
    .replace(/\./g, '')
    .replace(/ de /g, ' ')
}

/** Los inscritos activos (sin los cancelados), en orden alfabetico, numerados, con cuantos tienen ficha. */
export function listaInscritos(filas: InscritoParaLista[]) {
  const activas = filas
    .filter((f) => f.estado !== 'cancelado')
    .sort((a, b) => ORDEN.compare(a.nombre.trim(), b.nombre.trim()) || a.creado_en.localeCompare(b.creado_en))
  const filasLista: FilaLista[] = activas.map((f, i) => ({
    numero: i + 1,
    nombre: f.nombre.trim(),
    fecha: fechaInscripcion(f.creado_en),
    edad: f.edad,
    ficha: f.asistente_id ? 'tiene' : f.por_asignar ? 'por_asignar' : 'falta',
  }))
  return {
    filas: filasLista,
    total: filasLista.length,
    conFicha: filasLista.filter((f) => f.ficha === 'tiene').length,
    sinFicha: filasLista.filter((f) => f.ficha === 'falta').length,
    porAsignar: filasLista.filter((f) => f.ficha === 'por_asignar').length,
  }
}

/**
 * La escala de la imagen: 2 (nitida) mientras el lienzo quepa en lo que aguanta cualquier navegador. El iPhone no
 * pinta un lienzo de mas de ~16,7 millones de puntos (la imagen saldria vacia), asi que una lista larga se achica.
 */
export function escalaParaLienzo(ancho: number, alto: number, maximoPuntos = 16_000_000, escala = 2): number {
  if (!(ancho > 0) || !(alto > 0)) return escala
  return Math.min(escala, Math.sqrt(maximoPuntos / (ancho * alto)))
}
