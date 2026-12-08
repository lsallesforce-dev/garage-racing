// O PostgREST devolve no máximo 1000 linhas por request. Aqui a primeira página
// vai sozinha (é o caso comum) e, se vier cheia, as seguintes saem em paralelo:
// em fila, cada página custava mais uma ida e volta até o banco.

const PAGINA = 1000;
const LOTE = 4;

export async function buscarPaginado<T>(
  montar: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  teto: number,
  rotulo: string,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0, lote = 1; from < teto; lote = LOTE) {
    const paginas = await Promise.all(
      Array.from({ length: lote }, (_, i) => from + i * PAGINA)
        .filter(inicio => inicio < teto)
        .map(inicio => montar(inicio, inicio + PAGINA - 1)),
    );
    for (const { data, error } of paginas) {
      if (error) {
        console.error(`❌ [${rotulo}] erro ao paginar:`, error);
        return out;
      }
      out.push(...(data ?? []));
      if ((data ?? []).length < PAGINA) return out;
    }
    from += lote * PAGINA;
  }
  return out;
}
