-- Boletas de cortesía en los talleres: alguien le regala la entrada a otra persona (pedido de Sebastián del
-- 22 nov 2026, para la Cena de la Gratitud; él prefiere decir «boleta de cortesía» y no «cupo regalado»).
-- La inscripción es siempre de quien va; el pago se pone en ella. Tres casos llegan desde la invitación:
--   A. «Me dieron una boleta de cortesía»: se inscribe quien va y, si sabe, dice de quién es (regalo = 'recibido').
--   B. «Doy una boleta de cortesía y sé a quién»: quien la da inscribe a quien va y deja sus datos (regalo = 'regalado').
--   C. «Doy una boleta de cortesía y que la fundación escoja a quién»: queda una inscripción «Boleta de cortesía por asignar»
--      (por_asignar = true), sin documento ni edad, que el equipo después edita con los datos de quien la recibe.
-- El nombre y el celular de quien la da son internos: la boleta solo dice «Boleta de cortesía». Nada se marca como
-- pagado. Las inscripciones de antes quedan sin regalo y nada de lo que ya existe cambia.

alter table public.taller_inscripciones
  add column if not exists regalo text,
  add column if not exists regalo_de text,
  add column if not exists regalo_telefono text,
  add column if not exists por_asignar boolean not null default false;

alter table public.taller_inscripciones drop constraint if exists taller_inscripciones_regalo_valido;
alter table public.taller_inscripciones
  add constraint taller_inscripciones_regalo_valido check (
    (regalo is null or regalo in ('recibido', 'regalado'))
    and (regalo_de is null or char_length(regalo_de) between 2 and 120)
    and (regalo_telefono is null or regalo_telefono ~ '^[0-9]{7,15}$')
    -- sin cortesía no hay datos de quien la da, y una boleta por asignar siempre es una cortesía
    and (regalo is not null or (regalo_de is null and regalo_telefono is null))
    -- (con «is not distinct from»: un regalo vacío daría NULL y la regla lo dejaría pasar)
    and (not por_asignar or regalo is not distinct from 'regalado')
  );

comment on column public.taller_inscripciones.regalo is
  'Boleta de cortesía: recibido (lo contó quien va) o regalado (la inscribió quien la da). Null: no es cortesía.';
comment on column public.taller_inscripciones.regalo_de is
  'Nombre de quien dio la boleta de cortesía (interno: la boleta no lo muestra). Null si no se sabe.';
comment on column public.taller_inscripciones.regalo_telefono is
  'Celular de quien dio la boleta de cortesía, solo dígitos (interno).';
comment on column public.taller_inscripciones.por_asignar is
  'Boleta de cortesía que la fundación todavía no le asigna a nadie («Boleta de cortesía por asignar»).';
