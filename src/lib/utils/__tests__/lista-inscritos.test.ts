import { describe, expect, it } from 'vitest'
import { escalaParaLienzo, fechaInscripcion, listaInscritos } from '../lista-inscritos'

describe('lista de inscritos para el equipo', () => {
  const fila = (nombre: string, extra: Record<string, unknown> = {}) => ({
    nombre,
    creado_en: '2026-11-18T15:00:00Z',
    edad: null,
    estado: 'inscrito',
    asistente_id: null,
    ...extra,
  })

  it('va en orden alfabético sin importar tildes ni mayúsculas, sin los cancelados, y dice quién tiene ficha', () => {
    const r = listaInscritos([
      fila('valeria lopez', { asistente_id: 'a-1' }),
      fila('Álvaro Ruiz'),
      fila('Prueba de la invitación (borrar)', { estado: 'cancelado' }),
      fila('Boleta de cortesía por asignar', { por_asignar: true }),
      fila('Ana Gómez', { edad: 9 }),
    ])
    expect(r.filas.map((f) => f.nombre)).toEqual(['Álvaro Ruiz', 'Ana Gómez', 'Boleta de cortesía por asignar', 'valeria lopez'])
    expect(r.filas.map((f) => f.numero)).toEqual([1, 2, 3, 4])
    expect(r.filas.map((f) => f.ficha)).toEqual(['falta', 'falta', 'por_asignar', 'tiene'])
    expect(r).toMatchObject({ total: 4, conFicha: 1, sinFicha: 2, porAsignar: 1 })
    expect(r.filas[1].edad).toBe(9)
  })

  it('una lista larga se achica para que la imagen no salga vacía en el iPhone', () => {
    expect(escalaParaLienzo(760, 1200)).toBe(2)
    const escala = escalaParaLienzo(760, 9000)
    expect(escala).toBeLessThan(2)
    expect(760 * escala * 9000 * escala).toBeLessThanOrEqual(16_000_001)
  })

  it('la fecha va en hora de Colombia: lo de las 9 p. m. no se corre al día siguiente', () => {
    expect(fechaInscripcion('2026-11-19T02:00:00Z')).toBe('18 nov 2026')
    expect(fechaInscripcion('no-es-fecha')).toBe('')
  })
})
