// Aparece no clique do menu, antes de o servidor responder. O <Link> já
// pré-carrega até aqui; sem este arquivo a tela anterior ficava parada.
export default function Carregando() {
  return (
    <div className="p-4 md:p-8 bg-[#f4f4f2] min-h-screen w-full" aria-busy="true" aria-label="Carregando">
      <div className="max-w-7xl mx-auto space-y-4 animate-pulse">
        <div className="h-10 w-64 rounded-xl bg-gray-200" />
        <div className="h-28 rounded-3xl bg-white" />
        <div className="h-64 rounded-3xl bg-white" />
      </div>
    </div>
  );
}
