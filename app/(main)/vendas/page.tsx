"use client";

import { useEffect, useState, useCallback, useRef, forwardRef, useImperativeHandle } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useUserRole } from "@/components/SidebarWrapper";
import {
  X, Plus, Trash2, DollarSign, TrendingUp, TrendingDown,
  Package, ChevronDown, Check, Loader2, Users, ReceiptText,
  ArrowUpRight, ArrowDownRight, Car, Contact, FileSignature,
  BarChart3, Lock, LockOpen, Printer, ChevronLeft, ChevronRight, Eye, EyeOff,
} from "lucide-react";

// Recharts carregado sob demanda — não bloqueia o bundle inicial da página
const VendasGraficos = dynamic(() => import("@/components/VendasGraficos"), {
  ssr: false,
  loading: () => (
    <div className="space-y-4 animate-pulse">
      <div className="bg-white rounded-[2rem] border border-gray-100 p-6 h-[308px]">
        <div className="h-3 w-40 bg-gray-200 rounded-full mb-6" />
        <div className="h-[220px] bg-gray-100 rounded-xl" />
      </div>
      <div className="bg-white rounded-[2rem] border border-gray-100 p-6 h-[328px]">
        <div className="h-3 w-40 bg-gray-200 rounded-full mb-6" />
        <div className="h-[240px] bg-gray-100 rounded-xl" />
      </div>
    </div>
  ),
});

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface ItemFinanceiro {
  id: string;
  descricao: string;
  valor: number;
}

interface ItemGeral {
  id: string;
  tipo: "receita" | "despesa";
  descricao: string;
  valor: number;
  data: string;
}

interface Vendedor {
  id: string;
  nome: string;
  comissao_pct: number;
}

interface Cliente {
  id: string;
  nome: string;
  cpf: string | null;
  telefone: string | null;
  email: string | null;
  endereco: string | null;
  cidade: string | null;
  estado: string | null;
  cep: string | null;
}

interface Veiculo {
  id: string;
  marca: string;
  modelo: string;
  versao: string | null;
  ano: number | null;
  ano_modelo: string | null;
  placa: string | null;
  renavam: string | null;
  chassi: string | null;
  cor: string | null;
  combustivel: string | null;
  motor: string | null;
  quilometragem_estimada: number | null;
  codigo_fipe: string | null;
  valor_fipe: number | null;
  preco_sugerido: number | null;
  preco_compra: number | null;
  preco_venda_final: number | null;
  data_venda: string | null;
  data_compra: string | null;
  fornecedor: string | null;
  cliente_id: string | null;
  status_venda: string;
  capa_marketing_url: string | null;
  fotos: string[] | null;
  vendedor_id: string | null;
  despesas?: ItemFinanceiro[];
  receitas?: ItemFinanceiro[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(v: number | null | undefined) {
  if (v == null) return "—";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
}

function fmtCompact(v: number) {
  if (Math.abs(v) >= 1_000_000) return `R$ ${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `R$ ${(v / 1_000).toFixed(0)}k`;
  return fmt(v);
}

// Valor escondido pelo "olho" do financeiro (ver ModalSenha).
const OCULTO = "R$ ••••";

function parseNum(s: string): number | null {
  const n = parseFloat(s.replace(",", "."));
  return isNaN(n) ? null : n;
}

function calcLucro(v: Veiculo, despesas: ItemFinanceiro[], receitas: ItemFinanceiro[]): number | null {
  if (!v.preco_venda_final || !v.preco_compra) return null;
  const totalDesp = despesas.reduce((s, d) => s + d.valor, 0);
  const totalRec  = receitas.reduce((s, r) => s + r.valor, 0);
  return v.preco_venda_final - v.preco_compra - totalDesp + totalRec;
}

function mesAtual() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function labelMes(m: string) {
  const [ano, mesNum] = m.split("-");
  return new Date(parseInt(ano), parseInt(mesNum) - 1, 1)
    .toLocaleDateString("pt-BR", { month: "short", year: "2-digit" })
    .replace(".", "");
}

// ─── Mini-CRUD reutilizável (despesas e receitas) ─────────────────────────────

interface ListaItensHandle { flush: () => Promise<void>; }

const ListaItens = forwardRef<ListaItensHandle, {
  itens: ItemFinanceiro[];
  tabela: "despesas_veiculo" | "receitas_veiculo";
  veiculoId: string;
  cor: "red" | "green";
  onAlterado: (itens: ItemFinanceiro[]) => void;
}>(function ListaItens({ itens, tabela, veiculoId, cor, onAlterado }, ref) {
  const [desc, setDesc]     = useState("");
  const [valor, setValor]   = useState("");
  const [adding, setAdding] = useState(false);

  const descRef  = useRef(desc);
  const valorRef = useRef(valor);
  descRef.current  = desc;
  valorRef.current = valor;

  const total = itens.reduce((s, i) => s + i.valor, 0);
  const bg    = cor === "red" ? "bg-red-50 text-red-600" : "bg-green-50 text-green-600";

  async function adicionarInterno(d: string, v: string, currentItens: ItemFinanceiro[]) {
    if (!d || !v) return;
    setAdding(true);
    const res = await fetch("/api/financeiro/veiculo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tabela, veiculo_id: veiculoId, descricao: d, valor: parseNum(v) ?? 0 }),
    });
    const data = res.ok ? await res.json() : null;
    if (data) onAlterado([...currentItens, data]);
    setDesc(""); setValor("");
    setAdding(false);
  }

  async function adicionar(e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    await adicionarInterno(desc, valor, itens);
  }

  useImperativeHandle(ref, () => ({
    flush: () => adicionarInterno(descRef.current, valorRef.current, itens),
  }));

  async function remover(id: string, e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    if (!id) return;
    const res = await fetch("/api/financeiro/veiculo", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tabela, id }),
    });
    if (res.ok) onAlterado(itens.filter((i) => i.id !== id));
  }

  return (
    <div className="space-y-2">
      {itens.length === 0 && (
        <p className="text-center text-xs text-gray-400 py-6">Nenhum item cadastrado</p>
      )}
      {itens.map((item) => (
        <div key={item.id} className="flex items-center justify-between py-3 px-4 bg-gray-50 rounded-2xl">
          <div>
            <p className="text-sm font-bold text-gray-800">{item.descricao}</p>
            <p className={`text-xs font-black mt-0.5 ${cor === "red" ? "text-red-500" : "text-green-600"}`}>
              {fmt(item.valor)}
            </p>
          </div>
          <button onClick={(e) => remover(item.id, e)} className="p-2 hover:bg-red-50 rounded-xl transition-colors">
            <Trash2 size={13} className="text-red-400" />
          </button>
        </div>
      ))}

      {itens.length > 0 && (
        <div className={`flex justify-between items-center px-4 py-3 rounded-2xl ${bg}`}>
          <p className="text-[10px] font-black uppercase tracking-widest">Total</p>
          <p className="font-black">{fmt(total)}</p>
        </div>
      )}

      <div className="flex gap-2 pt-2">
        <input value={desc} onChange={(e) => setDesc(e.target.value)}
          placeholder={cor === "red" ? "Ex: Revisão, IPVA..." : "Ex: Comissão financiamento..."}
          className="flex-1 px-3 py-2.5 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:border-gray-400"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); adicionarInterno(desc, valor, itens); } }}
        />
        <input value={valor} onChange={(e) => setValor(e.target.value)}
          placeholder="R$" type="number"
          className="w-24 px-3 py-2.5 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:border-gray-400"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); adicionarInterno(desc, valor, itens); } }}
        />
        <button type="button" onClick={adicionar} disabled={adding || !desc || !valor}
          className={`p-2.5 text-white rounded-xl transition-colors disabled:opacity-40 ${
            cor === "red" ? "bg-gray-900 hover:bg-red-600" : "bg-gray-900 hover:bg-green-600"
          }`}>
          {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
        </button>
      </div>
    </div>
  );
});

// ─── SlideOver (detalhe do veículo) ───────────────────────────────────────────

function SlideOver({
  veiculo, vendedores, oculto, onClose, onReload,
}: {
  veiculo: Veiculo;
  vendedores: Vendedor[];
  /** Olho fechado: só Despesas e Venda, sem custo de compra nem lucro. */
  oculto: boolean;
  onClose: () => void;
  onReload: () => void;
}) {
  const [aba, setAba]     = useState<"aquisicao" | "despesas" | "receitas" | "venda" | "relatorio">(oculto ? "despesas" : "aquisicao");
  const [saving, setSaving] = useState(false);
  const [saved,  setSaved]  = useState(false);

  const [precoCompra, setPrecoCompra] = useState(veiculo.preco_compra ? String(veiculo.preco_compra) : "");
  const [placa, setPlaca]             = useState(veiculo.placa ?? "");
  const [dataCompra, setDataCompra]   = useState(veiculo.data_compra ?? "");
  const [fornecedor, setFornecedor]   = useState(veiculo.fornecedor ?? "");

  const [despesas, setDespesas] = useState<ItemFinanceiro[]>(veiculo.despesas ?? []);
  const [receitas, setReceitas] = useState<ItemFinanceiro[]>(veiculo.receitas ?? []);
  const despesasRef = useRef<ListaItensHandle>(null);
  const receitasRef = useRef<ListaItensHandle>(null);

  const [precoVenda,  setPrecoVenda]  = useState(String(veiculo.preco_venda_final ?? veiculo.preco_sugerido ?? ""));
  const [dataVenda,   setDataVenda]   = useState(veiculo.data_venda ?? "");
  const [vendedorId,  setVendedorId]  = useState(veiculo.vendedor_id ?? "");
  const [comissaoModo, setComissaoModo] = useState<"pct" | "valor">("pct");
  const [comissaoPct,  setComissaoPct]  = useState("");
  const [comissaoValDireto, setComissaoValDireto] = useState("");

  // Comprador
  const [clientes,       setClientes]       = useState<Cliente[]>([]);
  const [clienteId,      setClienteId]      = useState("");
  const [clienteSel,     setClienteSel]     = useState<Cliente | null>(null);
  const [buscaCliente,   setBuscaCliente]   = useState("");
  const [showDropCliente, setShowDropCliente] = useState(false);

  useEffect(() => {
    fetch("/api/clientes").then(r => r.ok ? r.json() : []).then(setClientes).catch(() => {});
  }, []);

  const vendedorSel = vendedores.find((v) => v.id === vendedorId);

  useEffect(() => {
    if (vendedorSel && !comissaoPct) setComissaoPct(String(vendedorSel.comissao_pct));
  }, [vendedorSel]);

  const lucro = calcLucro(
    { ...veiculo, preco_compra: parseNum(precoCompra), preco_venda_final: parseNum(precoVenda) },
    despesas, receitas
  );

  const comissaoCalculada = (() => {
    if (!vendedorSel) return null;
    if (comissaoModo === "valor") return parseNum(comissaoValDireto);
    if (lucro == null) return null;
    return lucro * (parseNum(comissaoPct) ?? 0) / 100;
  })();

  const margem = (() => {
    const compra = parseNum(precoCompra);
    const venda  = parseNum(precoVenda);
    if (!compra || !venda) return null;
    return ((venda - compra) / compra) * 100;
  })();

  async function salvarAquisicao(e: React.MouseEvent) {
    e.preventDefault(); setSaving(true);
    await fetch("/api/veiculo/patch", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ veiculoId: veiculo.id, fields: { preco_compra: parseNum(precoCompra), placa: placa || null, data_compra: dataCompra || null, fornecedor: fornecedor || null } }),
    });
    setSaving(false); setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    onReload();
  }

  async function salvarVendaEGerarContrato(e: React.MouseEvent) {
    e.preventDefault(); setSaving(true);

    // Abre janela em branco ANTES dos awaits — popup blocker exige gesto síncrono
    const win = window.open("", "_blank");

    await fetch("/api/veiculo/patch", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        veiculoId: veiculo.id,
        fields: {
          preco_venda_final: parseNum(precoVenda),
          data_venda: dataVenda || null,
          vendedor_id: vendedorId || null,
          cliente_id: clienteId || null,
          status_venda: parseNum(precoVenda) ? "VENDIDO" : "DISPONIVEL",
        },
      }),
    });

    if (vendedorId && comissaoModo === "pct" && comissaoPct) {
      await fetch("/api/financeiro/vendedor-comissao", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vendedorId, comissao_pct: parseNum(comissaoPct) }),
      });
    }

    try {
      const [lojaRes] = await Promise.all([fetch("/api/contratos/dados-vendedor")]);
      const loja = lojaRes.ok ? await lojaRes.json() : {};

      const contratoRes = await fetch("/api/contratos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          veiculo_id: veiculo.id,
          cliente_id: clienteId || null,
          dados: {
            vendedor: {
              nome: loja.nome_fantasia || loja.nome_empresa || "",
              cnpj: loja.cnpj || "",
              endereco: loja.endereco || "",
              cidade: loja.cidade || "",
              estado: loja.estado || "",
              logo_url: loja.logo_url || null,
            },
            comprador: {
              nome:     clienteSel?.nome     || "",
              cpf:      clienteSel?.cpf      || "",
              email:    clienteSel?.email    || "",
              endereco: clienteSel?.endereco || "",
              cidade:   clienteSel?.cidade   || "",
              estado:   clienteSel?.estado   || "",
              cep:      clienteSel?.cep      || "",
              telefone: clienteSel?.telefone || "",
            },
            veiculo: {
              marca: veiculo.marca || "",
              modelo: veiculo.modelo || "",
              versao: veiculo.versao || "",
              ano_fab: String(veiculo.ano || veiculo.ano_modelo || ""),
              ano_mod: String(veiculo.ano_modelo || ""),
              placa: veiculo.placa || "",
              renavam: veiculo.renavam || "",
              chassi: veiculo.chassi || "",
              cor: (veiculo as any).cor || "",
              combustivel: (veiculo as any).combustivel || "",
              cilindradas: (veiculo as any).cilindradas || null,
              potencia_cv: (veiculo as any).potencia_cv || null,
              motor: (veiculo as any).motor || "",
              quilometragem: (veiculo as any).quilometragem_estimada || null,
              codigo_fipe: (veiculo as any).codigo_fipe || "",
            },
            regularidade: { furto: "", multas: "", alienacao: "", outros: "" },
            valor_total: parseNum(precoVenda) || 0,
            pagamentos: [{ tipo: "dinheiro", valor: parseNum(precoVenda) || 0 }],
            observacoes: "",
            cidade_contrato: loja.cidade || "",
            data_assinatura: dataVenda || new Date().toISOString().split("T")[0],
            hora_assinatura: "",
          },
        }),
      });

      if (contratoRes.ok) {
        const contrato = await contratoRes.json();
        if (win) win.location.href = `/contratos/${contrato.id}/imprimir`;
        else window.open(`/contratos/${contrato.id}/imprimir`, "_blank");
      } else {
        win?.close();
      }
    } catch (err) {
      console.error("Erro ao gerar contrato:", err);
      win?.close();
    }

    setSaving(false); onReload(); onClose();
  }

  const img     = veiculo.capa_marketing_url ?? veiculo.fotos?.[0];
  const vendido = veiculo.status_venda === "VENDIDO";
  const todasAbas = [
    { key: "aquisicao", label: "Aquisição" },
    { key: "despesas",  label: "Despesas"  },
    { key: "receitas",  label: "Receitas"  },
    { key: "venda",     label: "Venda"     },
    { key: "relatorio", label: "Relatório" },
  ] as const;
  const abas = oculto ? todasAbas.filter((a) => a.key === "despesas" || a.key === "venda") : todasAbas;

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px]" onClick={onClose} />

      {/* Painel */}
      <div className="fixed right-0 top-0 bottom-0 z-50 w-full max-w-[720px] bg-white shadow-2xl flex flex-col" style={{ animation: "slideInRight 0.25s ease-out" }}>

        {/* Header — foto + nome + números rápidos */}
        <div className="relative flex-shrink-0">
          {img ? (
            <div className="h-44 w-full overflow-hidden">
              <img src={img} alt="" className="w-full h-full object-cover" />
              <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
            </div>
          ) : (
            <div className="h-44 bg-gray-900 flex items-center justify-center">
              <Car size={48} className="text-gray-700" />
            </div>
          )}

          <button onClick={onClose}
            className="absolute top-4 right-4 w-8 h-8 bg-black/40 hover:bg-black/60 backdrop-blur rounded-full flex items-center justify-center transition-colors">
            <X size={14} className="text-white" />
          </button>

          <span className={`absolute top-4 left-4 text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full ${
            vendido ? "bg-green-500 text-white" : "bg-blue-500 text-white"
          }`}>
            {vendido ? "Vendido" : "Estoque"}
          </span>

          {/* Overlay de info no rodapé da foto */}
          <div className="absolute bottom-0 left-0 right-0 px-5 pb-4">
            <p className="text-white font-black text-xl uppercase italic tracking-tight leading-tight drop-shadow-md">
              {veiculo.marca} {veiculo.modelo}
            </p>
            <p className="text-white/70 text-xs font-bold uppercase tracking-wider">
              {veiculo.versao ?? "—"} · {veiculo.ano_modelo ?? "—"}
              {veiculo.placa && <> · <span className="text-white font-black">{veiculo.placa}</span></>}
            </p>
          </div>
        </div>

        {/* Mini KPIs */}
        <div className="grid grid-cols-3 border-b border-gray-100 flex-shrink-0">
          {[
            { label: "Compra",   value: oculto ? OCULTO : fmt(parseNum(precoCompra)), color: "text-gray-900" },
            { label: "Despesas", value: fmt(despesas.reduce((s,d)=>s+d.valor,0) || null), color: "text-red-500" },
            oculto || lucro == null
              ? { label: "Venda", value: fmt(parseNum(precoVenda)), color: "text-gray-900" }
              : { label: "Lucro", value: fmt(lucro), color: lucro >= 0 ? "text-green-600" : "text-red-500" },
          ].map((k) => (
            <div key={k.label} className="px-4 py-3 text-center border-r last:border-r-0 border-gray-100">
              <p className="text-[9px] font-black uppercase tracking-widest text-gray-400 mb-1">{k.label}</p>
              <p className={`text-sm font-black ${k.color}`}>{k.value}</p>
            </div>
          ))}
        </div>

        {/* Abas */}
        <div className="flex border-b border-gray-100 flex-shrink-0">
          {abas.map((a) => (
            <button key={a.key} type="button" onClick={() => setAba(a.key)}
              className={`flex-1 py-3 text-[10px] font-black uppercase tracking-widest transition-colors ${
                aba === a.key ? "text-red-600 border-b-2 border-red-600" : "text-gray-400 hover:text-gray-700"
              }`}>
              {a.label}
            </button>
          ))}
        </div>

        {/* Conteúdo da aba */}
        <div className="flex-1 overflow-y-auto p-6">

          {aba === "aquisicao" && (
            <div className="space-y-5">
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">Preço de Compra</label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 font-bold">R$</span>
                  <input type="number" value={precoCompra} onChange={(e) => setPrecoCompra(e.target.value)}
                    className="w-full pl-10 pr-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold text-lg focus:outline-none focus:border-red-400"
                    placeholder="0" />
                </div>
              </div>
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">Placa</label>
                <input type="text" value={placa} onChange={(e) => setPlaca(e.target.value.toUpperCase())}
                  maxLength={8}
                  className="w-full px-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold text-lg uppercase tracking-widest focus:outline-none focus:border-red-400"
                  placeholder="ABC-1234" />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">Data de Compra</label>
                <input type="date" value={dataCompra} onChange={(e) => setDataCompra(e.target.value)}
                  className="w-full px-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold focus:outline-none focus:border-red-400" />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">De quem comprou (Fornecedor)</label>
                <input type="text" value={fornecedor} onChange={(e) => setFornecedor(e.target.value)}
                  className="w-full px-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold focus:outline-none focus:border-red-400"
                  placeholder="Nome ou empresa" />
              </div>
              <button type="button" onClick={salvarAquisicao} disabled={saving}
                className={`w-full py-4 text-white rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 ${
                  saved ? "bg-green-500" : "bg-gray-900 hover:bg-red-600"
                }`}>
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
                {saved ? "Salvo!" : "Salvar Aquisição"}
              </button>
            </div>
          )}

          {aba === "despesas" && (
            <ListaItens ref={despesasRef} itens={despesas} tabela="despesas_veiculo" veiculoId={veiculo.id}
              cor="red" onAlterado={setDespesas} />
          )}

          {aba === "receitas" && (
            <ListaItens ref={receitasRef} itens={receitas} tabela="receitas_veiculo" veiculoId={veiculo.id}
              cor="green" onAlterado={setReceitas} />
          )}

          {(aba === "despesas" || aba === "receitas") && (
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                if (saving) return;
                setSaving(true);
                await despesasRef.current?.flush();
                await receitasRef.current?.flush();
                setSaving(false);
                onReload(); setSaved(true); setTimeout(() => setSaved(false), 2000);
              }}
              className={`mt-6 w-full py-4 rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 ${
                saved ? "bg-green-500 text-white" : "bg-gray-900 hover:bg-red-600 text-white"
              }`}
            >
              <Check size={15} />
              {saved ? "Alterações salvas!" : "Salvar Alterações"}
            </button>
          )}

          {aba === "relatorio" && (() => {
            const totalDesp   = despesas.reduce((s, d) => s + d.valor, 0);
            const totalRec    = receitas.reduce((s, r) => s + r.valor, 0);
            const custoTotal  = (parseNum(precoCompra) ?? 0) + totalDesp;
            const lucroFicha  = parseNum(precoVenda) != null
              ? (parseNum(precoVenda)! - custoTotal + totalRec)
              : null;
            const margemFicha = parseNum(precoCompra) && parseNum(precoVenda)
              ? ((parseNum(precoVenda)! - parseNum(precoCompra)!) / parseNum(precoCompra)!) * 100
              : null;
            const compradorFicha = clienteSel
              ?? (veiculo.cliente_id ? clientes.find(c => c.id === veiculo.cliente_id) ?? null : null);
            const vendedorFicha  = vendedores.find(v => v.id === (vendedorId || veiculo.vendedor_id));

            const Sec = ({ title }: { title: string }) => (
              <p className="text-[9px] font-black uppercase tracking-[0.2em] text-gray-400 mb-3 mt-6 first:mt-0">{title}</p>
            );
            const Row = ({ label, value, hl }: { label: string; value: string | null | undefined; hl?: string }) => (
              value ? (
                <div className="flex justify-between py-2 border-b border-gray-50 last:border-0">
                  <span className="text-xs text-gray-500">{label}</span>
                  <span className={`text-xs font-black text-right max-w-[60%] ${hl ?? "text-gray-900"}`}>{value}</span>
                </div>
              ) : null
            );

            return (
              <div id="ficha-relatorio">
                {/* Botão imprimir */}
                <div className="flex justify-end mb-4">
                  <button
                    type="button"
                    onClick={() => {
                      const el = document.getElementById("ficha-relatorio");
                      if (!el) return;
                      const win = window.open("", "_blank");
                      if (!win) return;
                      win.document.write(`<html><head><title>Ficha — ${veiculo.marca} ${veiculo.modelo}</title>
                        <style>
                          body { font-family: sans-serif; padding: 32px; color: #111; }
                          h2 { font-size: 22px; font-weight: 900; text-transform: uppercase; font-style: italic; margin: 0 0 4px; }
                          p.sub { font-size: 11px; color: #888; margin: 0 0 24px; }
                          .sec { font-size: 9px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.15em; color: #888; margin: 20px 0 8px; border-bottom: 1px solid #eee; padding-bottom: 4px; }
                          .row { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid #f5f5f5; font-size: 12px; }
                          .row span:last-child { font-weight: 700; }
                          .green { color: #16a34a; } .red { color: #dc2626; } .amber { color: #d97706; }
                          @media print { body { padding: 16px; } }
                        </style></head><body>
                        <h2>${veiculo.marca} ${veiculo.modelo}</h2>
                        <p class="sub">${[veiculo.versao, veiculo.ano_modelo].filter(Boolean).join(" · ")}</p>
                        ${el.innerHTML}
                      </body></html>`);
                      win.document.close();
                      win.print();
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 bg-gray-900 hover:bg-red-600 text-white rounded-xl text-[9px] font-black uppercase tracking-widest transition-colors"
                  >
                    <Printer size={12} /> Imprimir Ficha
                  </button>
                </div>

                {/* IDENTIFICAÇÃO */}
                <Sec title="Identificação" />
                <div className="bg-gray-50 rounded-2xl px-4 py-2 mb-1">
                  <Row label="Marca" value={veiculo.marca} />
                  <Row label="Modelo" value={veiculo.modelo} />
                  <Row label="Versão" value={veiculo.versao} />
                  <Row label="Ano Fabricação" value={veiculo.ano ? String(veiculo.ano) : null} />
                  <Row label="Ano Modelo" value={veiculo.ano_modelo ? String(veiculo.ano_modelo) : null} />
                  <Row label="Cor" value={veiculo.cor} />
                  <Row label="Combustível" value={veiculo.combustivel} />
                  <Row label="Motor" value={veiculo.motor} />
                  <Row label="Quilometragem Est." value={veiculo.quilometragem_estimada ? `${veiculo.quilometragem_estimada.toLocaleString("pt-BR")} km` : null} />
                  <Row label="Placa" value={placa || veiculo.placa} />
                  <Row label="Renavam" value={veiculo.renavam} />
                  <Row label="Chassi" value={veiculo.chassi} />
                </div>

                {/* TABELA FIPE */}
                {(veiculo.codigo_fipe || veiculo.valor_fipe) && (
                  <>
                    <Sec title="Tabela FIPE" />
                    <div className="bg-gray-50 rounded-2xl px-4 py-2 mb-1">
                      <Row label="Código FIPE" value={veiculo.codigo_fipe} />
                      <Row label="Valor FIPE" value={veiculo.valor_fipe ? fmt(veiculo.valor_fipe) : null} />
                    </div>
                  </>
                )}

                {/* AQUISIÇÃO */}
                <Sec title="Aquisição" />
                <div className="bg-gray-50 rounded-2xl px-4 py-2 mb-1">
                  <Row label="Data de Compra" value={dataCompra ? new Date(dataCompra + "T12:00:00").toLocaleDateString("pt-BR") : null} />
                  <Row label="Preço de Compra" value={precoCompra ? fmt(parseNum(precoCompra)!) : null} />
                  <Row label="Fornecedor" value={fornecedor || veiculo.fornecedor} />
                </div>

                {/* DESPESAS */}
                {despesas.length > 0 && (
                  <>
                    <Sec title={`Despesas (${despesas.length})`} />
                    <div className="bg-red-50 rounded-2xl px-4 py-2 mb-1">
                      {despesas.map(d => (
                        <div key={d.id} className="flex justify-between py-2 border-b border-red-100/60 last:border-0">
                          <span className="text-xs text-gray-500">{d.descricao}</span>
                          <span className="text-xs font-black text-red-500">{fmt(d.valor)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between py-2 pt-3">
                        <span className="text-xs font-black uppercase tracking-widest text-red-600">Total</span>
                        <span className="text-xs font-black text-red-600">{fmt(totalDesp)}</span>
                      </div>
                    </div>
                  </>
                )}

                {/* RECEITAS EXTRAS */}
                {receitas.length > 0 && (
                  <>
                    <Sec title={`Receitas Extras (${receitas.length})`} />
                    <div className="bg-green-50 rounded-2xl px-4 py-2 mb-1">
                      {receitas.map(r => (
                        <div key={r.id} className="flex justify-between py-2 border-b border-green-100/60 last:border-0">
                          <span className="text-xs text-gray-500">{r.descricao}</span>
                          <span className="text-xs font-black text-green-600">{fmt(r.valor)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between py-2 pt-3">
                        <span className="text-xs font-black uppercase tracking-widest text-green-700">Total</span>
                        <span className="text-xs font-black text-green-700">{fmt(totalRec)}</span>
                      </div>
                    </div>
                  </>
                )}

                {/* RESULTADO */}
                <Sec title="Resultado" />
                <div className="bg-gray-900 rounded-2xl px-4 py-2 mb-1">
                  <div className="flex justify-between py-2 border-b border-white/10">
                    <span className="text-xs text-white/50">Custo Total (compra + despesas)</span>
                    <span className="text-xs font-black text-white">{fmt(custoTotal)}</span>
                  </div>
                  {totalRec > 0 && (
                    <div className="flex justify-between py-2 border-b border-white/10">
                      <span className="text-xs text-white/50">Receitas extras</span>
                      <span className="text-xs font-black text-green-400">+ {fmt(totalRec)}</span>
                    </div>
                  )}
                  {parseNum(precoVenda) != null && (
                    <div className="flex justify-between py-2 border-b border-white/10">
                      <span className="text-xs text-white/50">Preço de Venda</span>
                      <span className="text-xs font-black text-white">{fmt(parseNum(precoVenda)!)}</span>
                    </div>
                  )}
                  {lucroFicha != null && (
                    <div className="flex justify-between py-2 border-b border-white/10">
                      <span className="text-xs text-white/50">Lucro Bruto</span>
                      <span className={`text-xs font-black ${lucroFicha >= 0 ? "text-green-400" : "text-red-400"}`}>{fmt(lucroFicha)}</span>
                    </div>
                  )}
                  {margemFicha != null && (
                    <div className="flex justify-between py-2">
                      <span className="text-xs text-white/50">Margem sobre custo</span>
                      <span className={`text-xs font-black ${margemFicha >= 0 ? "text-green-400" : "text-red-400"}`}>{margemFicha > 0 ? "+" : ""}{margemFicha.toFixed(1)}%</span>
                    </div>
                  )}
                </div>

                {/* VENDA */}
                <Sec title="Venda" />
                <div className="bg-gray-50 rounded-2xl px-4 py-2 mb-1">
                  <Row label="Status" value={veiculo.status_venda} />
                  <Row label="Data da Venda" value={dataVenda ? new Date(dataVenda + "T12:00:00").toLocaleDateString("pt-BR") : (veiculo.data_venda ? new Date(veiculo.data_venda + "T12:00:00").toLocaleDateString("pt-BR") : null)} />
                  <Row label="Preço de Venda" value={parseNum(precoVenda) != null ? fmt(parseNum(precoVenda)!) : null} />
                  <Row label="Vendedor (interno)" value={vendedorFicha?.nome} />
                  <Row label="Comprador" value={compradorFicha?.nome} />
                  {compradorFicha?.cpf && <Row label="CPF Comprador" value={compradorFicha.cpf} />}
                  {compradorFicha?.telefone && <Row label="Telefone Comprador" value={compradorFicha.telefone} />}
                </div>
              </div>
            );
          })()}

          {aba === "venda" && (
            <div className="space-y-5">
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">Preço de Venda</label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 font-bold">R$</span>
                  <input type="number" value={precoVenda} onChange={(e) => setPrecoVenda(e.target.value)}
                    className="w-full pl-10 pr-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold text-lg focus:outline-none focus:border-red-400"
                    placeholder="0" />
                </div>
                {margem != null && (
                  <p className={`text-xs font-bold mt-1.5 ${margem >= 0 ? "text-green-600" : "text-red-500"}`}>
                    Margem bruta {margem > 0 ? "+" : ""}{margem.toFixed(1)}% sobre o custo
                  </p>
                )}
              </div>

              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">Data da Venda</label>
                <input type="date" value={dataVenda} onChange={(e) => setDataVenda(e.target.value)}
                  className="w-full px-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold focus:outline-none focus:border-red-400" />
              </div>

              {/* Comprador */}
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">Comprador</label>
                {clienteSel ? (
                  <div className="flex items-center justify-between px-4 py-3 bg-gray-50 border border-gray-200 rounded-2xl">
                    <div>
                      <p className="text-sm font-black text-gray-900">{clienteSel.nome}</p>
                      {clienteSel.cpf && <p className="text-[10px] text-gray-400 font-bold mt-0.5">CPF {clienteSel.cpf}</p>}
                    </div>
                    <button type="button" onClick={() => { setClienteSel(null); setClienteId(""); setBuscaCliente(""); }}
                      className="text-[9px] font-black uppercase text-gray-400 hover:text-red-500 transition-colors">Trocar</button>
                  </div>
                ) : (
                  <div className="relative">
                    <input
                      type="text"
                      value={buscaCliente}
                      onChange={e => { setBuscaCliente(e.target.value); setShowDropCliente(true); }}
                      onFocus={() => setShowDropCliente(true)}
                      placeholder="Buscar por nome ou CPF..."
                      className="w-full px-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold focus:outline-none focus:border-red-400"
                    />
                    {showDropCliente && (
                      <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-2xl shadow-xl max-h-48 overflow-y-auto">
                        {clientes
                          .filter(c => !buscaCliente || c.nome.toLowerCase().includes(buscaCliente.toLowerCase()) || (c.cpf ?? "").includes(buscaCliente))
                          .slice(0, 8)
                          .map(c => (
                            <button key={c.id} type="button"
                              onMouseDown={() => { setClienteSel(c); setClienteId(c.id); setBuscaCliente(""); setShowDropCliente(false); }}
                              className="w-full text-left px-4 py-3 hover:bg-gray-50 border-b border-gray-100 last:border-0 transition-colors">
                              <p className="text-sm font-bold text-gray-900">{c.nome}</p>
                              {c.cpf && <p className="text-[10px] text-gray-400">{c.cpf}</p>}
                            </button>
                          ))}
                        {clientes.filter(c => !buscaCliente || c.nome.toLowerCase().includes(buscaCliente.toLowerCase()) || (c.cpf ?? "").includes(buscaCliente)).length === 0 && (
                          <p className="px-4 py-3 text-xs text-gray-400 text-center">Nenhum cliente encontrado</p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 block">Vendedor</label>
                <div className="relative">
                  <select value={vendedorId} onChange={(e) => setVendedorId(e.target.value)}
                    className="w-full px-4 py-4 border border-gray-200 rounded-2xl text-gray-900 font-bold focus:outline-none focus:border-red-400 appearance-none bg-white">
                    <option value="">Sem vendedor</option>
                    {vendedores.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}
                  </select>
                  <ChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                </div>
              </div>

              {vendedorSel && (
                <div className="bg-gray-50 rounded-2xl p-4 space-y-3">
                  <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Comissão — {vendedorSel.nome}</p>
                  <div className="flex gap-2">
                    {(["pct", "valor"] as const).map((m) => (
                      <button key={m} type="button" onClick={() => setComissaoModo(m)}
                        className={`flex-1 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${
                          comissaoModo === m ? "bg-gray-900 text-white" : "bg-white border border-gray-200 text-gray-400"
                        }`}>
                        {m === "pct" ? "% do Lucro" : "Valor Fixo"}
                      </button>
                    ))}
                  </div>
                  {comissaoModo === "pct" ? (
                    <div className="flex items-center gap-2">
                      <input type="number" value={comissaoPct} onChange={(e) => setComissaoPct(e.target.value)}
                        className="w-20 text-center px-3 py-2 border border-gray-200 rounded-xl text-sm font-black focus:outline-none focus:border-red-400"
                        step="0.5" placeholder="3" />
                      <span className="text-sm font-bold text-gray-500">% sobre o lucro</span>
                    </div>
                  ) : (
                    <div className="relative">
                      <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">R$</span>
                      <input type="number" value={comissaoValDireto} onChange={(e) => setComissaoValDireto(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-xl text-gray-900 font-bold focus:outline-none focus:border-red-400"
                        placeholder="0,00" />
                    </div>
                  )}
                  <div className="space-y-1.5 pt-1 border-t border-gray-200">
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-500">Lucro bruto</span>
                      <span className={`font-black ${oculto ? "text-gray-400" : lucro != null ? (lucro >= 0 ? "text-green-600" : "text-red-500") : "text-gray-400"}`}>
                        {oculto ? OCULTO : fmt(lucro)}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="font-black text-gray-700">Comissão a pagar</span>
                      <span className="font-black text-gray-900">{oculto ? OCULTO : fmt(comissaoCalculada)}</span>
                    </div>
                  </div>
                </div>
              )}

              <button type="button" onClick={salvarVendaEGerarContrato} disabled={saving || !precoVenda}
                className="w-full py-4 bg-green-500 hover:bg-green-400 text-white rounded-2xl text-[11px] font-black uppercase tracking-widest transition-colors flex items-center justify-center gap-2 disabled:opacity-40">
                {saving ? <Loader2 size={15} className="animate-spin" /> : <FileSignature size={15} />}
                Salvar Venda e Gerar Contrato
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ─── Modal Comissões ──────────────────────────────────────────────────────────

function ModalComissoes({
  vendedores, veiculos, mes, onClose,
}: {
  vendedores: Vendedor[];
  veiculos: Veiculo[];
  mes: string;
  onClose: () => void;
}) {
  const vendidosMes = veiculos.filter((v) => v.status_venda === "VENDIDO" && v.data_venda?.startsWith(mes));

  const resumo = vendedores.map((vend) => {
    const vendas = vendidosMes.filter((v) => v.vendedor_id === vend.id);
    const totalLucro = vendas.reduce((s, v) => s + (calcLucro(v, v.despesas ?? [], v.receitas ?? []) ?? 0), 0);
    const comissao = (totalLucro * vend.comissao_pct) / 100;
    return { ...vend, vendas: vendas.length, totalLucro, comissao };
  });

  const totalComissoes = resumo.reduce((s, v) => s + v.comissao, 0);
  const [pagamentos, setPagamentos] = useState<Record<string, { id: string; data: string }>>({});
  const [datas, setDatas]           = useState<Record<string, string>>({});
  const [salvando, setSalvando]     = useState<Record<string, boolean>>({});

  useEffect(() => {
    async function carregarPagamentos() {
      const res = await fetch(`/api/financeiro/resumo`);
      if (!res.ok) return;
      const { geral } = await res.json();
      const map: Record<string, { id: string; data: string }> = {};
      (geral as { id: string; descricao: string; data: string }[])
        .filter((i) => i.descricao?.startsWith(`COMISSAO:`) && i.descricao?.endsWith(`:${mes}`))
        .forEach((item) => {
          const parts = item.descricao.split(":");
          if (parts.length === 3) map[parts[1]] = { id: item.id, data: item.data };
        });
      setPagamentos(map);
    }
    carregarPagamentos();
  }, [mes]);

  async function registrarPagamento(vendId: string, valor: number) {
    const data = datas[vendId] || new Date().toISOString().split("T")[0];
    setSalvando((p) => ({ ...p, [vendId]: true }));
    const res = await fetch("/api/financeiro/geral", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tipo: "despesa", descricao: `COMISSAO:${vendId}:${mes}`, valor, data }),
    });
    const inserted = res.ok ? await res.json() : null;
    if (inserted) setPagamentos((p) => ({ ...p, [vendId]: { id: inserted.id, data: inserted.data } }));
    setSalvando((p) => ({ ...p, [vendId]: false }));
  }

  async function desfazerPagamento(vendId: string) {
    const pag = pagamentos[vendId];
    if (!pag) return;
    await fetch("/api/financeiro/geral", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: pag.id }) });
    setPagamentos((p) => { const n = { ...p }; delete n[vendId]; return n; });
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-[2.5rem] w-full max-w-md shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between p-6 border-b border-gray-100">
          <div>
            <p className="font-black uppercase italic tracking-tight text-gray-900">Comissões do Mês</p>
            <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400 mt-0.5">
              {new Date(mes + "-01").toLocaleDateString("pt-BR", { month: "long", year: "numeric" })}
            </p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-xl transition-colors"><X size={16} className="text-gray-400" /></button>
        </div>
        <div className="p-6 space-y-3 max-h-[60vh] overflow-y-auto">
          {resumo.map((v) => {
            const pago = pagamentos[v.id];
            return (
              <div key={v.id} className={`p-4 rounded-2xl border ${pago ? "bg-green-50 border-green-100" : "bg-gray-50 border-transparent"}`}>
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-black text-gray-900 text-sm">{v.nome}</p>
                    <p className="text-[9px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">
                      {v.vendas} venda{v.vendas !== 1 ? "s" : ""} · {v.comissao_pct}% do lucro
                    </p>
                    {v.vendas > 0 && <p className="text-[9px] text-gray-500 mt-0.5">Lucro gerado: {fmt(v.totalLucro)}</p>}
                  </div>
                  <div className="text-right">
                    <p className={`font-black text-lg tracking-tighter ${v.comissao > 0 ? "text-green-600" : "text-gray-300"}`}>{fmt(v.comissao)}</p>
                    {v.vendas === 0 && <p className="text-[9px] text-gray-300 font-bold">sem vendas</p>}
                  </div>
                </div>
                {v.comissao > 0 && (
                  <div className="mt-3 pt-3 border-t border-gray-200/60">
                    {pago ? (
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="w-5 h-5 bg-green-500 rounded-full flex items-center justify-center"><Check size={11} className="text-white" /></span>
                          <span className="text-[10px] font-black text-green-700 uppercase tracking-widest">
                            Pago em {new Date(pago.data + "T12:00:00").toLocaleDateString("pt-BR")}
                          </span>
                        </div>
                        <button onClick={() => desfazerPagamento(v.id)} className="text-[9px] text-gray-400 hover:text-red-500 font-bold underline">Desfazer</button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <input type="date" value={datas[v.id] || new Date().toISOString().split("T")[0]}
                          onChange={(e) => setDatas((p) => ({ ...p, [v.id]: e.target.value }))}
                          className="flex-1 px-3 py-2 border border-gray-200 rounded-xl text-[11px] text-gray-700 focus:outline-none focus:border-green-400" />
                        <button onClick={() => registrarPagamento(v.id, v.comissao)} disabled={salvando[v.id]}
                          className="flex items-center gap-1.5 px-4 py-2 bg-gray-900 hover:bg-green-600 disabled:opacity-50 text-white text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors whitespace-nowrap">
                          {salvando[v.id] ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                          Registrar Baixa
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between px-6 py-4 border-t border-gray-100 bg-gray-50">
          <p className="text-[10px] font-black uppercase tracking-widest text-gray-500">Total a pagar</p>
          <p className="font-black text-xl tracking-tighter text-gray-900">{fmt(totalComissoes)}</p>
        </div>
      </div>
    </div>
  );
}

// ─── Modal Financeiro Geral ───────────────────────────────────────────────────

function ModalFinanceiroGeral({ itens, onAlterado, onClose }: {
  itens: ItemGeral[]; onAlterado: (itens: ItemGeral[]) => void; onClose: () => void;
}) {
  const [desc,  setDesc]  = useState("");
  const [valor, setValor] = useState("");
  const [tipo,  setTipo]  = useState<"receita" | "despesa">("despesa");
  const [data,  setData]  = useState(new Date().toISOString().slice(0, 10));
  const [adding, setAdding] = useState(false);

  const totRec  = itens.filter((i) => i.tipo === "receita").reduce((s, i) => s + i.valor, 0);
  const totDesp = itens.filter((i) => i.tipo === "despesa").reduce((s, i) => s + i.valor, 0);
  const saldo   = totRec - totDesp;

  async function adicionar(e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    if (!desc || !valor) return;
    setAdding(true);
    const res = await fetch("/api/financeiro/geral", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tipo, descricao: desc, valor: parseNum(valor) ?? 0, data }),
    });
    const row = res.ok ? await res.json() : null;
    if (row) onAlterado([...itens, row]);
    setDesc(""); setValor(""); setAdding(false);
  }

  async function remover(id: string, e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    await fetch("/api/financeiro/geral", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    onAlterado(itens.filter((i) => i.id !== id));
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-[2.5rem] w-full max-w-lg shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between p-6 border-b border-gray-100">
          <div>
            <p className="font-black uppercase italic tracking-tight text-gray-900">Outras Receitas / Despesas</p>
            <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400 mt-0.5">Itens não vinculados a veículos</p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-xl"><X size={16} className="text-gray-400" /></button>
        </div>
        <div className="p-6 space-y-2 max-h-64 overflow-y-auto">
          {itens.length === 0 && <p className="text-center text-xs text-gray-400 py-4">Nenhum item cadastrado</p>}
          {itens.map((item) => (
            <div key={item.id} className="flex items-center justify-between py-2.5 px-4 bg-gray-50 rounded-2xl">
              <div>
                <p className="text-sm font-bold text-gray-800">{item.descricao}</p>
                <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400">
                  {new Date(item.data + "T12:00:00").toLocaleDateString("pt-BR")}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <p className={`font-black text-sm ${item.tipo === "receita" ? "text-green-600" : "text-red-500"}`}>
                  {item.tipo === "receita" ? "+" : "−"}{fmt(item.valor)}
                </p>
                <button onClick={(e) => remover(item.id, e)} className="p-1.5 hover:bg-red-50 rounded-xl">
                  <Trash2 size={13} className="text-red-400" />
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="px-6 pb-4 space-y-3">
          <div className="flex gap-2">
            <button type="button" onClick={() => setTipo("despesa")}
              className={`flex-1 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all ${tipo === "despesa" ? "bg-red-500 text-white" : "bg-gray-100 text-gray-400"}`}>Despesa</button>
            <button type="button" onClick={() => setTipo("receita")}
              className={`flex-1 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all ${tipo === "receita" ? "bg-green-500 text-white" : "bg-gray-100 text-gray-400"}`}>Receita</button>
          </div>
          <div className="flex gap-2">
            <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Descrição"
              className="flex-1 px-3 py-2.5 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:border-gray-400"
              onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
            <input value={valor} onChange={(e) => setValor(e.target.value)} placeholder="R$" type="number"
              className="w-24 px-3 py-2.5 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:border-gray-400"
              onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
          </div>
          <div className="flex gap-2">
            <input type="date" value={data} onChange={(e) => setData(e.target.value)}
              className="flex-1 px-3 py-2.5 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:border-gray-400" />
            <button type="button" onClick={adicionar} disabled={adding || !desc || !valor}
              className="px-5 py-2.5 bg-gray-900 hover:bg-red-600 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-colors disabled:opacity-40 flex items-center gap-2">
              {adding ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Adicionar
            </button>
          </div>
        </div>
        <div className="grid grid-cols-3 border-t border-gray-100">
          {[
            { label: "Receitas",  value: fmt(totRec),  color: "text-green-600" },
            { label: "Despesas",  value: fmt(totDesp), color: "text-red-500"   },
            { label: "Saldo",     value: fmt(saldo),   color: saldo >= 0 ? "text-green-600" : "text-red-500" },
          ].map((k, i) => (
            <div key={k.label} className={`px-5 py-3 text-center ${i < 2 ? "border-r border-gray-100" : ""}`}>
              <p className="text-[8px] font-black uppercase tracking-widest text-gray-400">{k.label}</p>
              <p className={`font-black text-sm ${k.color}`}>{k.value}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Modal Relatórios + Fechamento ───────────────────────────────────────────

interface Fechamento {
  id: string; mes: string; fechado_em: string;
  faturamento: number; custo_total: number; lucro_bruto: number;
  comissoes: number; lucro_liquido: number; qtd_vendas: number;
}

function ModalRelatorios({
  veiculos, vendedores, itensGeral, onClose,
}: {
  veiculos: Veiculo[];
  vendedores: Vendedor[];
  itensGeral: ItemGeral[];
  onClose: () => void;
}) {
  const meses = Array.from(new Set([
    ...veiculos.filter(v => v.data_venda).map(v => v.data_venda!.slice(0, 7)),
    ...itensGeral.filter(i => i.data).map(i => i.data.slice(0, 7)),
  ])).sort((a, b) => b.localeCompare(a));

  const [mesSel, setMesSel]       = useState(meses[0] ?? mesAtual());
  const [aba, setAba]             = useState<"vendas" | "comissoes" | "fechamento">("vendas");
  const [fechamentos, setFechs]   = useState<Fechamento[]>([]);
  const [fechando, setFechando]   = useState(false);
  const [reabrindo, setReabrindo] = useState(false);
  const [loadingFechs, setLoadingFechs] = useState(true);

  useEffect(() => {
    fetch("/api/financeiro/fechamento")
      .then(r => r.json())
      .then(d => { setFechs(Array.isArray(d) ? d : []); setLoadingFechs(false); });
  }, []);

  const vendidosMes  = veiculos.filter(v => v.status_venda === "VENDIDO" && v.data_venda?.startsWith(mesSel));
  const faturamento  = vendidosMes.reduce((s, v) => s + (v.preco_venda_final ?? 0), 0);
  const custoTotal   = vendidosMes.reduce((s, v) => s + (v.preco_compra ?? 0) + (v.despesas ?? []).reduce((d, x) => d + x.valor, 0), 0);
  const lucroBruto   = vendidosMes.reduce((s, v) => s + (calcLucro(v, v.despesas ?? [], v.receitas ?? []) ?? 0), 0);
  const saldoGeral   = itensGeral.filter(i => i.data?.startsWith(mesSel)).reduce((s, i) => i.tipo === "receita" ? s + i.valor : s - i.valor, 0);
  const comissoes    = vendedores.reduce((s, vend) => {
    const vs = vendidosMes.filter(v => v.vendedor_id === vend.id);
    const l  = vs.reduce((ll, v) => ll + (calcLucro(v, v.despesas ?? [], v.receitas ?? []) ?? 0), 0);
    return s + (l * vend.comissao_pct) / 100;
  }, 0);
  const lucroLiquido = lucroBruto + saldoGeral - comissoes;

  const fechamentoAtual = fechamentos.find(f => f.mes === mesSel);
  const mesFechado = !!fechamentoAtual;

  async function fecharMes() {
    if (!confirm(`Fechar ${labelMes(mesSel)} com lucro líquido de ${fmt(lucroLiquido)}?\n\nEsse snapshot ficará gravado e pode ser reaberto depois.`)) return;
    setFechando(true);
    const snapshot = vendidosMes.map(v => ({
      id: v.id, marca: v.marca, modelo: v.modelo, versao: v.versao,
      data_venda: v.data_venda, preco_compra: v.preco_compra,
      preco_venda_final: v.preco_venda_final,
      lucro: calcLucro(v, v.despesas ?? [], v.receitas ?? []),
      vendedor_id: v.vendedor_id,
    }));
    const res = await fetch("/api/financeiro/fechamento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mes: mesSel, faturamento, custo_total: custoTotal, lucro_bruto: lucroBruto, comissoes, lucro_liquido: lucroLiquido, qtd_vendas: vendidosMes.length, snapshot }),
    });
    if (res.ok) {
      const novo = await res.json();
      setFechs(prev => [novo, ...prev.filter(f => f.mes !== mesSel)]);
    }
    setFechando(false);
  }

  async function reabrirMes() {
    if (!confirm(`Reabrir ${labelMes(mesSel)}? O snapshot será removido.`)) return;
    setReabrindo(true);
    await fetch("/api/financeiro/fechamento", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mes: mesSel }),
    });
    setFechs(prev => prev.filter(f => f.mes !== mesSel));
    setReabrindo(false);
  }

  function imprimirRelatorio() {
    const url = `/relatorio?mes=${mesSel}`;
    const win = window.open("", "_blank");
    if (win) win.location.href = url;
  }

  const mesIdx  = meses.indexOf(mesSel);
  const mesAnterior = meses[mesIdx + 1];
  const mesPosterior = meses[mesIdx - 1];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white rounded-[2rem] w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl">

        {/* Header */}
        <div className="flex items-center justify-between px-8 py-5 border-b border-gray-100 flex-shrink-0">
          <div className="flex items-center gap-3">
            <BarChart3 size={18} className="text-red-600" />
            <h2 className="text-base font-black uppercase tracking-tighter text-gray-900">Relatórios</h2>
          </div>
          {/* Seletor de mês */}
          <div className="flex items-center gap-2">
            <button onClick={() => mesAnterior && setMesSel(mesAnterior)} disabled={!mesAnterior}
              className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-20 transition-colors">
              <ChevronLeft size={14} />
            </button>
            <select value={mesSel} onChange={e => setMesSel(e.target.value)}
              className="px-3 py-1.5 border border-gray-200 rounded-xl text-sm font-black text-gray-900 focus:outline-none focus:border-gray-400 capitalize">
              {meses.map(m => (
                <option key={m} value={m}>{labelMes(m)}{fechamentos.find(f => f.mes === m) ? " 🔒" : ""}</option>
              ))}
            </select>
            <button onClick={() => mesPosterior && setMesSel(mesPosterior)} disabled={!mesPosterior}
              className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-20 transition-colors">
              <ChevronRight size={14} />
            </button>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-xl transition-colors">
            <X size={18} />
          </button>
        </div>

        {/* Resumo do mês selecionado */}
        <div className="grid grid-cols-5 gap-0 border-b border-gray-100 flex-shrink-0">
          {[
            { label: "Faturamento",   value: fmt(faturamento),  color: "text-gray-900"  },
            { label: "Custo Total",   value: fmt(custoTotal),   color: "text-red-500"   },
            { label: "Lucro Bruto",   value: fmt(lucroBruto),   color: lucroBruto >= 0 ? "text-green-600" : "text-red-500" },
            { label: "Comissões",     value: fmt(comissoes),    color: "text-amber-600" },
            { label: "Lucro Líquido", value: fmt(lucroLiquido), color: lucroLiquido >= 0 ? "text-green-700" : "text-red-600" },
          ].map((k, i) => (
            <div key={k.label} className={`px-5 py-3 text-center ${i < 4 ? "border-r border-gray-100" : ""} ${k.label === "Lucro Líquido" ? "bg-gray-50" : ""}`}>
              <p className="text-[8px] font-black uppercase tracking-widest text-gray-400 mb-0.5">{k.label}</p>
              <p className={`text-sm font-black ${k.color}`}>{k.value}</p>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-100 flex-shrink-0">
          {([
            { key: "vendas",      label: `Vendas (${vendidosMes.length})` },
            { key: "comissoes",   label: "Comissões" },
            { key: "fechamento",  label: mesFechado ? "🔒 Fechado" : "Fechar Mês" },
          ] as const).map(t => (
            <button key={t.key} onClick={() => setAba(t.key)}
              className={`px-6 py-3 text-[10px] font-black uppercase tracking-widest transition-colors ${
                aba === t.key ? "text-red-600 border-b-2 border-red-600" : "text-gray-400 hover:text-gray-700"
              }`}>
              {t.label}
            </button>
          ))}
          <div className="ml-auto flex items-center pr-4">
            <button onClick={imprimirRelatorio}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-gray-900 hover:bg-red-600 text-white rounded-xl text-[9px] font-black uppercase tracking-widest transition-colors">
              <Printer size={12} /> Imprimir / PDF
            </button>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto p-6">

          {/* ABA: VENDAS */}
          {aba === "vendas" && (
            vendidosMes.length === 0 ? (
              <p className="text-center text-gray-300 text-sm py-10">Nenhuma venda em {labelMes(mesSel)}</p>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-gray-100">
                    {["Veículo", "Data", "Compra", "Despesas", "Venda", "Lucro", "Margem %", "Vendedor"].map(h => (
                      <th key={h} className="pb-2 text-[8px] font-black uppercase tracking-widest text-gray-400 pr-4 whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {vendidosMes.map(v => {
                    const despTotal = (v.despesas ?? []).reduce((s, d) => s + d.valor, 0);
                    const lucro     = calcLucro(v, v.despesas ?? [], v.receitas ?? []);
                    const margem    = v.preco_compra && v.preco_venda_final
                      ? ((v.preco_venda_final - v.preco_compra) / v.preco_compra) * 100 : null;
                    const vend      = vendedores.find(vd => vd.id === v.vendedor_id);
                    return (
                      <tr key={v.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                        <td className="py-2.5 pr-4">
                          <p className="text-xs font-black uppercase italic text-gray-900 whitespace-nowrap">{v.marca} {v.modelo}</p>
                          <p className="text-[9px] text-gray-400">{v.versao ?? "—"} · {v.ano_modelo ?? "—"}</p>
                        </td>
                        <td className="py-2.5 pr-4 text-xs text-gray-600 whitespace-nowrap">
                          {v.data_venda ? new Date(v.data_venda + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "—"}
                        </td>
                        <td className="py-2.5 pr-4 text-xs text-gray-600 whitespace-nowrap">{v.preco_compra ? fmt(v.preco_compra) : "—"}</td>
                        <td className="py-2.5 pr-4 text-xs whitespace-nowrap">
                          {despTotal > 0 ? <span className="text-red-500">{fmt(despTotal)}</span> : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="py-2.5 pr-4 text-xs font-bold text-gray-800 whitespace-nowrap">{v.preco_venda_final ? fmt(v.preco_venda_final) : "—"}</td>
                        <td className="py-2.5 pr-4 text-xs font-black whitespace-nowrap">
                          {lucro != null ? <span className={lucro >= 0 ? "text-green-600" : "text-red-500"}>{fmt(lucro)}</span> : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="py-2.5 pr-4 text-xs whitespace-nowrap">
                          {margem != null ? <span className={margem >= 0 ? "text-green-500" : "text-red-400"}>{margem > 0 ? "+" : ""}{margem.toFixed(1)}%</span> : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="py-2.5 text-xs text-gray-500 whitespace-nowrap">{vend?.nome ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-gray-200">
                    <td className="pt-3 text-[9px] font-black uppercase tracking-widest text-gray-400">{vendidosMes.length} venda{vendidosMes.length !== 1 ? "s" : ""}</td>
                    <td />
                    <td className="pt-3 text-xs font-black text-gray-700">{fmt(custoTotal)}</td>
                    <td />
                    <td className="pt-3 text-xs font-black text-gray-700">{fmt(faturamento)}</td>
                    <td className="pt-3 text-xs font-black text-green-700">{fmt(lucroBruto)}</td>
                    <td /><td />
                  </tr>
                </tfoot>
              </table>
            )
          )}

          {/* ABA: COMISSÕES */}
          {aba === "comissoes" && (
            vendedores.length === 0 ? (
              <p className="text-center text-gray-300 text-sm py-10">Nenhum vendedor cadastrado</p>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-gray-100">
                    {["Vendedor", "Vendas", "Faturamento", "Lucro Gerado", "Comissão %", "Valor a Pagar"].map(h => (
                      <th key={h} className="pb-2 text-[8px] font-black uppercase tracking-widest text-gray-400 pr-6">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {vendedores.map(vend => {
                    const vs       = vendidosMes.filter(v => v.vendedor_id === vend.id);
                    const fat      = vs.reduce((s, v) => s + (v.preco_venda_final ?? 0), 0);
                    const lucroV   = vs.reduce((s, v) => s + (calcLucro(v, v.despesas ?? [], v.receitas ?? []) ?? 0), 0);
                    const comissao = (lucroV * vend.comissao_pct) / 100;
                    return (
                      <tr key={vend.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                        <td className="py-3 pr-6 text-sm font-black text-gray-900">{vend.nome}</td>
                        <td className="py-3 pr-6 text-sm font-bold text-gray-600">{vs.length}</td>
                        <td className="py-3 pr-6 text-sm font-bold text-gray-600">{fmt(fat)}</td>
                        <td className="py-3 pr-6 text-sm font-bold">
                          <span className={lucroV >= 0 ? "text-green-600" : "text-red-500"}>{fmt(lucroV)}</span>
                        </td>
                        <td className="py-3 pr-6 text-sm font-bold text-amber-600">{vend.comissao_pct}%</td>
                        <td className="py-3 text-sm font-black text-amber-700">{fmt(comissao)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-gray-200">
                    <td className="pt-3 text-[9px] font-black uppercase tracking-widest text-gray-400" colSpan={5}>Total a pagar</td>
                    <td className="pt-3 text-sm font-black text-amber-700">{fmt(comissoes)}</td>
                  </tr>
                </tfoot>
              </table>
            )
          )}

          {/* ABA: FECHAMENTO */}
          {aba === "fechamento" && (
            <div className="max-w-lg mx-auto space-y-6">
              {mesFechado && fechamentoAtual ? (
                <div className="bg-green-50 border border-green-200 rounded-2xl p-6 text-center space-y-3">
                  <div className="flex items-center justify-center gap-2 text-green-700">
                    <Lock size={20} />
                    <p className="font-black uppercase tracking-widest text-sm">Mês Fechado</p>
                  </div>
                  <p className="text-[10px] text-green-600 font-bold uppercase tracking-widest">
                    Fechado em {new Date(fechamentoAtual.fechado_em).toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </p>
                  <div className="grid grid-cols-2 gap-3 mt-4 text-left">
                    {[
                      { label: "Faturamento",   value: fmt(fechamentoAtual.faturamento)  },
                      { label: "Custo Total",   value: fmt(fechamentoAtual.custo_total)  },
                      { label: "Lucro Bruto",   value: fmt(fechamentoAtual.lucro_bruto)  },
                      { label: "Comissões",     value: fmt(fechamentoAtual.comissoes)    },
                      { label: "Lucro Líquido", value: fmt(fechamentoAtual.lucro_liquido) },
                      { label: "Vendas",        value: String(fechamentoAtual.qtd_vendas) },
                    ].map(k => (
                      <div key={k.label} className="bg-white rounded-xl px-4 py-2.5 border border-green-100">
                        <p className="text-[8px] font-black uppercase tracking-widest text-gray-400">{k.label}</p>
                        <p className="text-sm font-black text-gray-900">{k.value}</p>
                      </div>
                    ))}
                  </div>
                  <button onClick={reabrirMes} disabled={reabrindo}
                    className="flex items-center gap-2 mx-auto mt-4 px-5 py-2.5 border border-gray-300 hover:border-red-400 hover:text-red-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-colors disabled:opacity-40">
                    {reabrindo ? <Loader2 size={13} className="animate-spin" /> : <LockOpen size={13} />}
                    Reabrir mês
                  </button>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 space-y-3">
                    <p className="text-[9px] font-black uppercase tracking-widest text-amber-600">Resumo para fechamento — {labelMes(mesSel)}</p>
                    <div className="grid grid-cols-2 gap-3">
                      {[
                        { label: "Faturamento",   value: fmt(faturamento),  hl: false },
                        { label: "Custo Total",   value: fmt(custoTotal),   hl: false },
                        { label: "Lucro Bruto",   value: fmt(lucroBruto),   hl: false },
                        { label: "Outras Rec/Desp", value: fmt(saldoGeral), hl: false },
                        { label: "Comissões",     value: fmt(comissoes),    hl: false },
                        { label: "Lucro Líquido", value: fmt(lucroLiquido), hl: true  },
                      ].map(k => (
                        <div key={k.label} className={`rounded-xl px-4 py-2.5 border ${k.hl ? "bg-gray-900 border-gray-900" : "bg-white border-amber-100"}`}>
                          <p className={`text-[8px] font-black uppercase tracking-widest ${k.hl ? "text-white/50" : "text-gray-400"}`}>{k.label}</p>
                          <p className={`text-sm font-black ${k.hl ? (lucroLiquido >= 0 ? "text-green-400" : "text-red-400") : "text-gray-900"}`}>{k.value}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                  <p className="text-[10px] text-gray-400 text-center leading-relaxed">
                    O fechamento salva um snapshot congelado deste mês.<br/>Você pode reabrir para correções quando precisar.
                  </p>
                  <button onClick={fecharMes} disabled={fechando}
                    className="w-full flex items-center justify-center gap-2 py-4 bg-gray-900 hover:bg-red-600 text-white rounded-2xl font-black uppercase tracking-widest text-[11px] transition-all disabled:opacity-40">
                    {fechando ? <Loader2 size={15} className="animate-spin" /> : <Lock size={15} />}
                    {fechando ? "Fechando..." : `Fechar ${labelMes(mesSel)}`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Modal Senha (olho do financeiro) ─────────────────────────────────────────
// A tela abre com lucro, custo e comissão escondidos; só despesas e valor de
// venda ficam à vista. A senha é conferida no servidor (/api/financeiro/pin).
// Na primeira vez não existe senha: o dono cria ali mesmo (digita duas vezes).

function ModalSenha({ onOk, onClose }: { onOk: () => void; onClose: () => void }) {
  const [pin, setPin]           = useState("");
  const [erro, setErro]         = useState(false);
  const [checando, setChecando] = useState(false);
  // null = ainda perguntando ao servidor se a loja já tem senha
  const [definida, setDefinida] = useState<boolean | null>(null);
  const [confirma, setConfirma] = useState("");
  const [msgErro, setMsgErro]   = useState("");
  const criando = definida === false;

  useEffect(() => {
    fetch("/api/financeiro/pin")
      .then((r) => r.json())
      .then((d) => setDefinida(!!d?.definida))
      .catch(() => setDefinida(true));
  }, []);

  async function conferir(e: React.FormEvent) {
    e.preventDefault();
    if (!pin || checando || definida === null) return;
    if (criando) {
      if (pin.length < 4) { setErro(true); setMsgErro("Use pelo menos 4 caracteres"); return; }
      if (pin !== confirma) { setErro(true); setMsgErro("As duas senhas não são iguais"); setConfirma(""); return; }
    }
    setChecando(true);
    const res = await fetch("/api/financeiro/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    }).catch(() => null);
    setChecando(false);
    if (res?.ok) { onOk(); return; }
    const d = await res?.json().catch(() => null);
    // 409 = outra aba criou a senha antes; passa a pedir a senha normal.
    if (res?.status === 409) setDefinida(true);
    setMsgErro(d?.error || (criando ? "Não foi possível salvar" : "Senha incorreta"));
    setErro(true); setPin(""); setConfirma("");
  }

  return (
    <div className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={onClose}>
      <form onSubmit={conferir} onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-3xl p-6 w-full max-w-xs shadow-2xl space-y-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 bg-gray-900 rounded-xl flex items-center justify-center">
            <Lock size={15} className="text-white" />
          </div>
          <div>
            <p className="font-black uppercase italic tracking-tight text-gray-900 leading-tight">
              {criando ? "Criar senha" : "Ver valores"}
            </p>
            <p className="text-[10px] text-gray-400">
              {criando ? "Primeiro acesso: escolha a senha do financeiro" : "Digite a senha do financeiro"}
            </p>
          </div>
        </div>
        <input type="password" autoComplete="new-password" autoFocus value={pin}
          onChange={(e) => { setPin(e.target.value); setErro(false); }}
          className={`w-full text-center tracking-[0.5em] px-4 py-3 border rounded-2xl text-lg font-black text-gray-900 focus:outline-none ${
            erro ? "border-red-400" : "border-gray-200 focus:border-red-400"
          }`}
          placeholder="••••" />
        {criando && (
          <>
            <input type="password" autoComplete="new-password" value={confirma}
              onChange={(e) => { setConfirma(e.target.value); setErro(false); }}
              className="w-full text-center tracking-[0.5em] px-4 py-3 border border-gray-200 focus:border-red-400 rounded-2xl text-lg font-black text-gray-900 focus:outline-none"
              placeholder="••••" aria-label="Repita a senha" />
            <p className="text-[10px] text-gray-400 text-center leading-relaxed">
              Só você sabe essa senha — nem a AutoZap consegue ver. Se esquecer, peça o reset ao suporte.
            </p>
          </>
        )}
        {erro && <p className="text-[10px] font-bold text-red-500 text-center">{msgErro || "Senha incorreta"}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={onClose}
            className="flex-1 py-3 border border-gray-200 text-gray-500 rounded-2xl text-[10px] font-black uppercase tracking-widest">
            Cancelar
          </button>
          <button type="submit" disabled={!pin || checando || definida === null || (criando && !confirma)}
            className="flex-1 py-3 bg-gray-900 hover:bg-red-600 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest transition-colors disabled:opacity-40 flex items-center justify-center gap-1.5">
            {checando ? <Loader2 size={12} className="animate-spin" /> : <Eye size={12} />} {criando ? "Criar" : "Ver"}
          </button>
        </div>
      </form>
    </div>
  );
}

// ─── Página Principal ─────────────────────────────────────────────────────────

export default function VendasPage() {
  const [veiculos,   setVeiculos]   = useState<Veiculo[]>([]);
  const [vendedores, setVendedores] = useState<Vendedor[]>([]);
  const [selecionado, setSelecionado] = useState<Veiculo | null>(null);
  const [verComissoes, setVerComissoes] = useState(false);
  const [verGeral,     setVerGeral]     = useState(false);
  const [itensGeral,   setItensGeral]   = useState<ItemGeral[]>([]);
  const [loading,        setLoading]        = useState(true);
  const [filtro,         setFiltro]         = useState<"todos" | "estoque" | "vendido">("todos");
  // Filtros da lista (mesmos do Estoque Inteligente) — não mexem nos números do topo
  const [filtroMarca,    setFiltroMarca]    = useState("");
  const [filtroModelo,   setFiltroModelo]   = useState("");
  const [filtroAno,      setFiltroAno]      = useState("");
  const [filtroValorMin, setFiltroValorMin] = useState("");
  const [filtroValorMax, setFiltroValorMax] = useState("");
  const [verRelatorios,  setVerRelatorios]  = useState(false);
  const [verGraficos,    setVerGraficos]    = useState(false);
  const [fechamentoDate, setFechamentoDate] = useState("");

  // Olho do financeiro: a tela SEMPRE abre fechada (some ao recarregar). Fechado,
  // só despesas e valor de venda aparecem; o resto vira OCULTO e os atalhos pra
  // relatório/gráfico/comissão pedem a senha antes de abrir.
  const [aberto, setAberto] = useState(false);
  const [senhaPara, setSenhaPara] = useState<(() => void) | null>(null);
  const exigir = (acao: () => void) => (aberto ? acao() : setSenhaPara(() => acao));
  const sec = (s: string) => (aberto ? s : OCULTO);

  // Vendedor não acessa o financeiro da loja — redireciona para a visão dele
  const router = useRouter();
  const { isVendedor } = useUserRole();
  useEffect(() => {
    if (isVendedor) router.replace("/minhas-vendas");
  }, [isVendedor, router]);

  const carregar = useCallback(async () => {
    if (isVendedor) return; // não busca dados financeiros para vendedor
    const res = await fetch("/api/financeiro/resumo");
    if (!res.ok) return;
    const { veiculos: lista, vendedores: vend, geral } = await res.json();

    setVeiculos(lista);
    setVendedores(vend);
    setItensGeral(geral);
    setLoading(false);
    setSelecionado((prev) => prev ? lista.find((v: { id: string }) => v.id === prev.id) ?? null : null);
  }, [isVendedor]);

  useEffect(() => { carregar(); }, [carregar]);

  useEffect(() => {
    const saved = localStorage.getItem("garage_fechamento");
    if (saved) setFechamentoDate(saved);
  }, []);

  function salvarFechamento(date: string) {
    setFechamentoDate(date);
    localStorage.setItem("garage_fechamento", date);
  }

  const mes = mesAtual();
  const mesLabel = new Date().toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

  const estoque     = veiculos.filter((v) => v.status_venda !== "VENDIDO");
  const vendidos    = veiculos.filter((v) => v.status_venda === "VENDIDO");
  const vendidosMes = vendidos.filter((v) => v.data_venda?.startsWith(mes));

  const faturamentoMes    = vendidosMes.reduce((s, v) => s + (v.preco_venda_final ?? 0), 0);
  const lucroVeiculosMes  = vendidosMes.reduce((s, v) => s + (calcLucro(v, v.despesas ?? [], v.receitas ?? []) ?? 0), 0);
  const saldoGeralMes     = itensGeral.filter((i) => i.data?.startsWith(mes)).reduce((s, i) => i.tipo === "receita" ? s + i.valor : s - i.valor, 0);
  const lucroMes          = lucroVeiculosMes + saldoGeralMes;
  const totalEstoqueCusto = estoque.reduce((s, v) => s + (v.preco_compra ?? 0) + (v.despesas ?? []).reduce((d, x) => d + x.valor, 0), 0);
  const despesasMes       = [...estoque, ...vendidosMes].reduce((s, v) => s + (v.despesas ?? []).reduce((d, x) => d + x.valor, 0), 0);
  const totalComissoesMes = vendedores.reduce((s, vend) => {
    const vendas = vendidosMes.filter((v) => v.vendedor_id === vend.id);
    const lucroVend = vendas.reduce((l, v) => l + (calcLucro(v, v.despesas ?? [], v.receitas ?? []) ?? 0), 0);
    return s + (lucroVend * vend.comissao_pct) / 100;
  }, 0);
  const saldoGeral = itensGeral.reduce((s, i) => i.tipo === "receita" ? s + i.valor : s - i.valor, 0);
  const margemMedia = faturamentoMes > 0 ? (lucroVeiculosMes / faturamentoMes) * 100 : null;

  // Histórico mensal
  const mesesComDados = Array.from(new Set([
    ...vendidos.filter((v) => v.data_venda).map((v) => v.data_venda!.slice(0, 7)),
    ...itensGeral.filter((i) => i.data).map((i) => i.data.slice(0, 7)),
  ])).sort((a, b) => b.localeCompare(a));

  function calcLucroMes(m: string) {
    const veicsM = vendidos.filter((v) => v.data_venda?.startsWith(m));
    const lucroV = veicsM.reduce((s, v) => s + (calcLucro(v, v.despesas ?? [], v.receitas ?? []) ?? 0), 0);
    const saldoG = itensGeral.filter((i) => i.data?.startsWith(m)).reduce((s, i) => i.tipo === "receita" ? s + i.valor : s - i.valor, 0);
    return lucroV + saldoG;
  }

  const anoAtual = new Date().getFullYear().toString();
  const lucroAnual = mesesComDados.filter((m) => m.startsWith(anoAtual)).reduce((s, m) => s + calcLucroMes(m), 0);

  const normalizar = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const anoDe   = (v: Veiculo) => String(v.ano_modelo || v.ano || "");
  const valorDe = (v: Veiculo) => v.preco_venda_final ?? v.preco_sugerido ?? 0;
  // A FIPE grava "GM - Chevrolet" e o cadastro manual "Chevrolet": é a mesma marca.
  const chaveMarca = (m: string | null) => normalizar(m ?? "").replace(/^\w+\s+-\s+/, "").trim();
  const marcasUnicas = [...veiculos.reduce((mapa, v) => {
    const k = chaveMarca(v.marca);
    const nome = (v.marca ?? "").replace(/^\w+\s+-\s+/, "").trim();
    // Entre "HONDA" e "Honda", mostra a que não está toda em maiúsculas.
    const atual = mapa.get(k);
    if (k && (!atual || (atual === atual.toUpperCase() && nome !== nome.toUpperCase()))) mapa.set(k, nome);
    return mapa;
  }, new Map<string, string>())].sort((a, b) => a[0].localeCompare(b[0]));
  const anosUnicos   = [...new Set(veiculos.map(anoDe).filter(Boolean))].sort((a, b) => b.localeCompare(a));
  const termos       = normalizar(filtroModelo).split(/\s+/).filter(Boolean);
  const temFiltro    = !!(filtroMarca || filtroModelo || filtroAno || filtroValorMin || filtroValorMax);

  const filtrados = (filtro === "todos" ? veiculos : filtro === "estoque" ? estoque : vendidos).filter((v) => {
    if (filtroMarca && chaveMarca(v.marca) !== filtroMarca) return false;
    if (filtroAno && anoDe(v) !== filtroAno) return false;
    if (filtroValorMin && valorDe(v) < Number(filtroValorMin)) return false;
    if (filtroValorMax && valorDe(v) > Number(filtroValorMax)) return false;
    const texto = normalizar([v.marca, v.modelo, v.versao, v.placa, v.placa?.replace(/\W/g, "")].filter(Boolean).join(" "));
    return termos.every((t) => texto.includes(t));
  });

  const limparFiltros = () => {
    setFiltroMarca(""); setFiltroModelo(""); setFiltroAno(""); setFiltroValorMin(""); setFiltroValorMax("");
  };

  // Vendedor é redirecionado para /minhas-vendas (useEffect acima) — nunca renderiza o financeiro da loja
  if (isVendedor) return null;

  return (
    <div className="p-6 md:p-10 bg-[#f4f4f2] min-h-screen font-sans">
      <div className="max-w-7xl mx-auto space-y-8">

        {/* ── Hero ─────────────────────────────────────────────────────────── */}
        <div className="bg-gray-900 rounded-[2rem] p-5 md:p-7 text-white relative overflow-hidden">
          {/* Decoração de fundo */}
          <div className="absolute -right-16 -top-16 w-64 h-64 bg-white/5 rounded-full" />
          <div className="absolute -right-6 -bottom-20 w-48 h-48 bg-white/5 rounded-full" />

          <div className="relative">
            <div className="flex items-start justify-between flex-wrap gap-3 mb-5">
              <div>
                <p className="text-white/50 text-xs font-black uppercase tracking-[0.3em] mb-1">Financeiro</p>
                <h1 className="text-2xl md:text-3xl font-black italic uppercase tracking-tighter leading-none capitalize">
                  {mesLabel}
                </h1>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => exigir(() => setVerGraficos(true))}
                  className="flex items-center gap-1.5 px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-full text-[10px] font-black uppercase tracking-widest transition-all">
                  <BarChart3 size={12} /> Gráficos
                </button>
                <button onClick={() => exigir(() => setVerRelatorios(true))}
                  className="flex items-center gap-1.5 px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-full text-[10px] font-black uppercase tracking-widest transition-all">
                  <Printer size={12} /> Relatórios
                </button>
                {aberto && (
                  <span className={`px-4 py-2 rounded-full text-xs font-black uppercase tracking-widest ${
                    lucroMes >= 0 ? "bg-green-500/20 text-green-400" : "bg-red-500/20 text-red-400"
                  }`}>
                    {lucroMes >= 0 ? "▲" : "▼"} {margemMedia != null ? `${margemMedia.toFixed(1)}% margem` : "sem vendas"}
                  </span>
                )}
                <button onClick={() => (aberto ? setAberto(false) : setSenhaPara(() => () => {}))}
                  title={aberto ? "Esconder valores" : "Ver valores"}
                  className="w-9 h-9 bg-white/10 hover:bg-white/20 text-white rounded-full flex items-center justify-center transition-all">
                  {aberto ? <Eye size={15} /> : <EyeOff size={15} />}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 md:gap-10">
              <div>
                <p className="text-white/40 text-[10px] font-black uppercase tracking-widest mb-2">Lucro Bruto do Mês</p>
                <p className={`text-3xl md:text-4xl font-black tracking-tighter leading-none ${!aberto ? "text-white/40" : lucroMes >= 0 ? "text-green-400" : "text-red-400"}`}>
                  {sec(fmtCompact(lucroMes))}
                </p>
                <p className="text-white/30 text-xs mt-1">veículos + outras receitas</p>
              </div>
              <div>
                <p className="text-white/40 text-[10px] font-black uppercase tracking-widest mb-2">Faturamento</p>
                <p className={`text-3xl md:text-4xl font-black tracking-tighter leading-none ${aberto ? "text-white" : "text-white/40"}`}>
                  {sec(fmtCompact(faturamentoMes))}
                </p>
                <p className="text-white/30 text-xs mt-1">{vendidosMes.length} venda{vendidosMes.length !== 1 ? "s" : ""} no mês</p>
              </div>
              <div>
                <p className="text-white/40 text-[10px] font-black uppercase tracking-widest mb-2">Acumulado {anoAtual}</p>
                <p className={`text-3xl md:text-4xl font-black tracking-tighter leading-none ${!aberto ? "text-white/40" : lucroAnual >= 0 ? "text-white" : "text-red-400"}`}>
                  {sec(fmtCompact(lucroAnual))}
                </p>
                <p className="text-white/30 text-xs mt-1">{mesesComDados.filter((m) => m.startsWith(anoAtual)).length} mês(es) com dados</p>
              </div>
            </div>
          </div>
        </div>

        {/* ── KPIs secundários ─────────────────────────────────────────────── */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            {
              label: "Estoque em Custo", value: sec(fmt(totalEstoqueCusto)),
              sub: `${estoque.length} veículos`, icon: Package, color: "blue" as const,
            },
            {
              label: "Despesas do Mês", value: fmt(despesasMes),
              sub: "estoque + vendas", icon: TrendingDown, color: "red" as const,
            },
            {
              label: "Comissões a Pagar", value: sec(fmt(totalComissoesMes)),
              sub: `${vendedores.length} vendedor${vendedores.length !== 1 ? "es" : ""}`,
              icon: Users, color: "amber" as const, onClick: () => exigir(() => setVerComissoes(true)),
            },
          ].map((k) => {
            const bg  = { blue: "bg-blue-50 border-blue-100", red: "bg-red-50 border-red-100", amber: "bg-amber-50 border-amber-100" };
            const ico = { blue: "text-blue-400", red: "text-red-400", amber: "text-amber-500" };
            return (
              <div key={k.label}
                className={`rounded-2xl border p-5 ${bg[k.color]} ${k.onClick ? "cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all" : ""}`}
                onClick={k.onClick}>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">{k.label}</p>
                  <k.icon size={15} className={ico[k.color]} />
                </div>
                <p className="text-xl font-black tracking-tighter text-gray-900">{k.value}</p>
                <p className="text-[10px] text-gray-400 mt-1">{k.sub}</p>
                {k.onClick && <p className="text-[8px] font-black uppercase tracking-widest text-gray-300 mt-2">clique para detalhes →</p>}
              </div>
            );
          })}

          {/* Card Outras Rec./Desp. — destaque por cor dinâmica */}
          <div
            className={`rounded-2xl border p-5 cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all ${
              !aberto ? "bg-gray-50 border-gray-200" : saldoGeral >= 0 ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"
            }`}
            onClick={() => exigir(() => setVerGeral(true))}
          >
            <div className="flex items-center justify-between mb-3">
              <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Outras Rec./Desp.</p>
              <button type="button" onClick={(e) => { e.stopPropagation(); exigir(() => setVerGeral(true)); }}
                className="w-8 h-8 bg-gray-900 hover:bg-red-600 text-white rounded-xl flex items-center justify-center transition-colors">
                <Plus size={16} />
              </button>
            </div>
            <p className={`text-xl font-black tracking-tighter ${!aberto ? "text-gray-900" : saldoGeral >= 0 ? "text-green-700" : "text-red-600"}`}>
              {sec(fmt(saldoGeral))}
            </p>
            <p className="text-[10px] text-gray-400 mt-1">saldo geral</p>
            <p className="text-[8px] font-black uppercase tracking-widest text-gray-300 mt-2">clique para detalhes →</p>
          </div>
        </div>

        {/* ── Faixa de resultados ──────────────────────────────────────────── */}
        <div className="bg-white rounded-2xl border border-gray-100 px-6 py-4">
          <div className="flex items-center gap-8 overflow-x-auto pb-1 scrollbar-hide">

            {mesesComDados.length === 0 ? (
              <p className="text-xs text-gray-300 py-2 whitespace-nowrap">Sem dados históricos ainda</p>
            ) : (
              <>
                {/* Label fixo à esquerda */}
                <p className="text-[9px] font-black uppercase tracking-widest text-gray-400 whitespace-nowrap flex-shrink-0">
                  Resultados
                </p>

                <div className="w-px h-8 bg-gray-100 flex-shrink-0" />

                {/* Meses — ordem cronológica */}
                {[...mesesComDados].reverse().map((m) => {
                  const lucro   = calcLucroMes(m);
                  const ehAtual = m === mes;
                  return (
                    <div key={m} className="flex flex-col items-center gap-1 flex-shrink-0">
                      <span className={`text-xs font-black whitespace-nowrap ${!aberto ? "text-gray-400" : lucro >= 0 ? "text-green-600" : "text-red-500"}`}>
                        {sec(fmt(lucro))}
                      </span>
                      <span className={`text-[10px] font-bold capitalize whitespace-nowrap ${ehAtual ? "text-gray-700 font-black" : "text-gray-400"}`}>
                        {labelMes(m)}{ehAtual ? " ●" : ""}
                      </span>
                    </div>
                  );
                })}

                {/* Divisor + Total ano — sempre no final */}
                <div className="w-px h-8 bg-gray-100 flex-shrink-0 ml-auto" />
                <div className="flex flex-col items-center gap-1 flex-shrink-0">
                  <span className={`text-xs font-black whitespace-nowrap ${!aberto ? "text-gray-400" : lucroAnual >= 0 ? "text-green-600" : "text-red-500"}`}>
                    {sec(fmt(lucroAnual))}
                  </span>
                  <span className="text-[10px] font-black uppercase tracking-widest text-gray-400 whitespace-nowrap">
                    Total {anoAtual}
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* ── Tabela de veículos + Histórico ───────────────────────────────── */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">

          {/* Tabela */}
          <div className="xl:col-span-2 bg-white rounded-[2rem] border border-gray-100 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-4 border-b border-gray-100">
              <div className="flex gap-1.5">
                {(["todos", "estoque", "vendido"] as const).map((f) => (
                  <button key={f} onClick={() => setFiltro(f)}
                    className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest transition-all ${
                      filtro === f ? "bg-gray-900 text-white" : "bg-gray-100 text-gray-400 hover:text-gray-700"
                    }`}>
                    {f === "todos" ? "Todos" : f === "estoque" ? "Estoque" : "Vendidos"}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-3">
                <p className="text-[10px] text-gray-400 font-bold">{filtrados.length} veículo{filtrados.length !== 1 ? "s" : ""}</p>
                <Link href="/clientes"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-900 text-gray-500 hover:text-white transition-all text-[9px] font-black uppercase tracking-widest">
                  <Contact size={12} />
                  Clientes
                </Link>
              </div>
            </div>

            {/* Filtros */}
            <div className="px-4 sm:px-6 py-3 grid grid-cols-2 md:grid-cols-4 gap-2 border-b border-gray-100">
              <div className="flex flex-col gap-0.5 min-w-0">
                <label htmlFor="vendas-marca" className="text-[9px] font-black uppercase tracking-widest text-gray-400 px-1">Marca</label>
                <select id="vendas-marca" value={filtroMarca} onChange={(e) => setFiltroMarca(e.target.value)} className="bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-gray-700 placeholder-gray-300 focus:outline-none focus:border-red-300 focus:ring-1 focus:ring-red-100 transition-all">
                  <option value="">Todas</option>
                  {marcasUnicas.map(([k, nome]) => <option key={k} value={k}>{nome}</option>)}
                </select>
              </div>
              <div className="flex flex-col gap-0.5 min-w-0">
                <label htmlFor="vendas-modelo" className="text-[9px] font-black uppercase tracking-widest text-gray-400 px-1">Modelo ou placa</label>
                <input id="vendas-modelo" type="text" value={filtroModelo} onChange={(e) => setFiltroModelo(e.target.value)}
                  placeholder="Ex: Onix, ABC1D23" className="bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-gray-700 placeholder-gray-300 focus:outline-none focus:border-red-300 focus:ring-1 focus:ring-red-100 transition-all" />
              </div>
              <div className="flex flex-col gap-0.5 min-w-0">
                <label htmlFor="vendas-ano" className="text-[9px] font-black uppercase tracking-widest text-gray-400 px-1">Ano</label>
                <select id="vendas-ano" value={filtroAno} onChange={(e) => setFiltroAno(e.target.value)} className="bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-gray-700 placeholder-gray-300 focus:outline-none focus:border-red-300 focus:ring-1 focus:ring-red-100 transition-all">
                  <option value="">Todos</option>
                  {anosUnicos.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
              <div className="flex flex-col gap-0.5 min-w-0">
                <label htmlFor="vendas-valor-min" className="text-[9px] font-black uppercase tracking-widest text-gray-400 px-1">Valor (R$)</label>
                <div className="flex gap-1.5">
                  <input id="vendas-valor-min" type="number" value={filtroValorMin} onChange={(e) => setFiltroValorMin(e.target.value)}
                    placeholder="Mín" className="w-1/2 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-gray-700 placeholder-gray-300 focus:outline-none focus:border-red-300 focus:ring-1 focus:ring-red-100 transition-all" />
                  <input type="number" aria-label="Valor máximo" value={filtroValorMax} onChange={(e) => setFiltroValorMax(e.target.value)}
                    placeholder="Máx" className="w-1/2 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-gray-700 placeholder-gray-300 focus:outline-none focus:border-red-300 focus:ring-1 focus:ring-red-100 transition-all" />
                </div>
              </div>
            </div>
            {temFiltro && (
              <div className="flex items-center justify-between px-4 sm:px-6 py-2 border-b border-gray-100 bg-gray-50/50">
                <span className="text-[10px] font-black uppercase tracking-widest text-gray-400">
                  {filtrados.length} resultado{filtrados.length !== 1 ? "s" : ""}
                </span>
                <button onClick={limparFiltros}
                  className="text-[10px] font-black uppercase tracking-widest text-red-500 hover:text-red-700 transition-colors flex items-center gap-1">
                  <X size={11} /> Limpar filtros
                </button>
              </div>
            )}

            {loading ? (
              <div className="flex justify-center py-16"><Loader2 size={22} className="animate-spin text-gray-300" /></div>
            ) : filtrados.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-gray-300">
                <Car size={36} className="mb-3" />
                <p className="text-sm font-bold">{temFiltro ? "Nenhum veículo encontrado com esses filtros." : "Nenhum veículo"}</p>
              </div>
            ) : (
              <div className="divide-y divide-gray-50">
                {/* Cabeçalho */}
                <div className="hidden md:grid grid-cols-[auto_1fr_repeat(4,_80px)_64px] items-center px-5 py-2 bg-gray-50">
                  <div className="w-10" />
                  <p className="text-[8px] font-black uppercase tracking-widest text-gray-400 pl-3">Veículo</p>
                  {["Compra", "Desp.", "Venda", "Lucro"].map((h) => (
                    <p key={h} className="text-[8px] font-black uppercase tracking-widest text-gray-400 text-right">{h}</p>
                  ))}
                  <div />
                </div>

                {filtrados.map((v) => {
                  const img       = v.capa_marketing_url ?? v.fotos?.[0];
                  const despTotal = (v.despesas ?? []).reduce((s, d) => s + d.valor, 0);
                  const recTotal  = (v.receitas ?? []).reduce((s, r) => s + r.valor, 0);
                  const lucro     = calcLucro(v, v.despesas ?? [], v.receitas ?? []);
                  const vendido   = v.status_venda === "VENDIDO";
                  const margem    = v.preco_compra && v.preco_venda_final
                    ? ((v.preco_venda_final - v.preco_compra) / v.preco_compra) * 100
                    : null;

                  return (
                    <button key={v.id} onClick={() => setSelecionado(v)}
                      className="w-full grid grid-cols-[auto_1fr] md:grid-cols-[auto_1fr_repeat(4,_80px)_64px] items-center px-5 py-3.5 hover:bg-gray-50 transition-colors text-left group gap-x-3">

                      {/* Foto */}
                      <div className="w-10 h-8 rounded-lg overflow-hidden bg-gray-100 flex-shrink-0">
                        {img
                          ? <img src={img} alt="" className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" />
                          : <div className="w-full h-full bg-gray-200 flex items-center justify-center"><Car size={12} className="text-gray-400" /></div>
                        }
                      </div>

                      {/* Nome */}
                      <div className="pl-3 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-black uppercase italic text-sm text-gray-900 truncate tracking-tight">
                            {v.marca} {v.modelo}
                          </p>
                          <span className={`flex-shrink-0 hidden sm:inline text-[7px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full ${
                            vendido ? "bg-green-100 text-green-700" : "bg-blue-100 text-blue-700"
                          }`}>
                            {vendido ? "Vendido" : "Estoque"}
                          </span>
                        </div>
                        <p className="text-[9px] text-gray-400 font-bold uppercase tracking-wider truncate">
                          {v.versao ?? "—"} · {v.ano_modelo ?? "—"}
                          {v.placa && <> · <span className="text-gray-600 font-black">{v.placa}</span></>}
                        </p>
                      </div>

                      {/* Números — só desktop */}
                      <p className="hidden md:block text-xs font-bold text-gray-600 text-right">{v.preco_compra ? sec(fmt(v.preco_compra)) : <span className="text-gray-300">—</span>}</p>
                      <p className="hidden md:block text-xs font-bold text-right">
                        {despTotal > 0 ? <span className="text-red-500">{fmt(despTotal)}</span> : <span className="text-gray-300">—</span>}
                      </p>
                      <p className="hidden md:block text-xs font-bold text-right">
                        {v.preco_venda_final ? <span className="text-gray-800">{fmt(v.preco_venda_final)}</span> : <span className="text-gray-300">—</span>}
                      </p>
                      <div className="hidden md:flex flex-col items-end">
                        {lucro != null && !aberto ? (
                          <span className="text-xs font-black text-gray-400">{OCULTO}</span>
                        ) : lucro != null ? (
                          <>
                            <span className={`text-xs font-black ${lucro >= 0 ? "text-green-600" : "text-red-500"}`}>{fmt(lucro)}</span>
                            {margem != null && (
                              <span className={`text-[8px] font-bold ${margem >= 0 ? "text-green-500" : "text-red-400"}`}>
                                {margem > 0 ? "+" : ""}{margem.toFixed(0)}%
                              </span>
                            )}
                          </>
                        ) : <span className="text-gray-300 text-xs">—</span>}
                      </div>

                      {/* Seta */}
                      <div className="hidden md:flex justify-end">
                        <ArrowUpRight size={13} className="text-gray-300 group-hover:text-red-400 transition-colors" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Histórico mensal */}
            <div className="bg-white rounded-[2rem] border border-gray-100 p-6">
              <div className="flex items-center justify-between mb-3">
                <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Histórico</p>
                <button onClick={() => exigir(() => setVerRelatorios(true))}
                  className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest text-gray-400 hover:text-red-600 transition-colors">
                  <BarChart3 size={11} /> Relatórios
                </button>
              </div>

              {mesesComDados.length === 0 ? (
                <p className="text-center text-xs text-gray-300 py-4">Nenhum dado ainda</p>
              ) : (
                <div className="space-y-1.5 max-h-64 overflow-y-auto">
                  {mesesComDados.map((m) => {
                    const lucro   = calcLucroMes(m);
                    const ehAtual = m === mes;
                    const [ano, mesNum] = m.split("-");
                    const label = new Date(parseInt(ano), parseInt(mesNum) - 1, 1)
                      .toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(".", "");
                    return (
                      <button key={m} onClick={() => exigir(() => setVerRelatorios(true))}
                        className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:opacity-80 transition-opacity ${
                          ehAtual ? "bg-blue-50" : "bg-gray-50"
                        }`}>
                        <div className="flex items-center gap-2.5">
                          <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                            ehAtual ? "bg-blue-400" : "bg-gray-300"
                          }`} />
                          <div className="text-left">
                            <p className="text-xs font-black text-gray-800 capitalize">{label}</p>
                            {ehAtual && <p className="text-[7px] font-bold uppercase text-blue-400 tracking-widest">atual</p>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {aberto && (lucro >= 0
                            ? <ArrowUpRight size={10} className="text-green-500" />
                            : <ArrowDownRight size={10} className="text-red-500" />
                          )}
                          <p className={`text-xs font-black ${!aberto ? "text-gray-400" : lucro >= 0 ? "text-green-600" : "text-red-500"}`}>
                            {sec(fmtCompact(lucro))}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
        </div>
      </div>

      {/* SlideOver */}
      {selecionado && (
        <SlideOver
          // key: abrir/fechar o olho com o painel aberto remonta nas abas certas
          key={`${selecionado.id}-${aberto}`}
          veiculo={selecionado}
          vendedores={vendedores}
          oculto={!aberto}
          onClose={() => { setSelecionado(null); carregar(); }}
          onReload={carregar}
        />
      )}

      {senhaPara && (
        <ModalSenha
          onOk={() => { const acao = senhaPara; setAberto(true); setSenhaPara(null); acao(); }}
          onClose={() => setSenhaPara(null)}
        />
      )}

      {verComissoes && (
        <ModalComissoes vendedores={vendedores} veiculos={veiculos} mes={mes} onClose={() => setVerComissoes(false)} />
      )}

      {verGeral && (
        <ModalFinanceiroGeral itens={itensGeral} onAlterado={setItensGeral} onClose={() => setVerGeral(false)} />
      )}

      {verRelatorios && (
        <ModalRelatorios
          veiculos={veiculos}
          vendedores={vendedores}
          itensGeral={itensGeral}
          onClose={() => setVerRelatorios(false)}
        />
      )}

      {verGraficos && (
        <ModalGraficos
          veiculos={veiculos}
          vendedores={vendedores}
          itensGeral={itensGeral}
          onClose={() => setVerGraficos(false)}
        />
      )}
    </div>
  );
}

// ─── Modal Gráficos ───────────────────────────────────────────────────────────

function ModalGraficos({
  veiculos, vendedores, itensGeral, onClose,
}: {
  veiculos: Veiculo[];
  vendedores: Vendedor[];
  itensGeral: ItemGeral[];
  onClose: () => void;
}) {
  const [fechamentos, setFechs] = useState<Fechamento[]>([]);

  useEffect(() => {
    fetch("/api/financeiro/fechamento")
      .then((r) => r.json())
      .then((d) => setFechs(Array.isArray(d) ? d : []));
  }, []);

  const mesAtualStr = mesAtual();

  // Monta série: últimos 11 fechamentos + mês atual ao vivo
  function calcMes(m: string) {
    const vendidosM = veiculos.filter((v) => v.status_venda === "VENDIDO" && v.data_venda?.startsWith(m));
    const fat = vendidosM.reduce((s, v) => s + (v.preco_venda_final ?? 0), 0);
    const custo = vendidosM.reduce((s, v) =>
      s + (v.preco_compra ?? 0) + (v.despesas ?? []).reduce((d, x) => d + x.valor, 0), 0);
    const saldoG = itensGeral.filter((i) => i.data?.startsWith(m)).reduce((s, i) =>
      i.tipo === "receita" ? s + i.valor : s - i.valor, 0);
    const lucroV = fat - custo;
    const comissoes = vendedores.reduce((s, vd) => {
      const lucroVend = vendidosM.filter((v) => v.vendedor_id === vd.id)
        .reduce((l, v) => l + (v.preco_venda_final ?? 0) - (v.preco_compra ?? 0) - (v.despesas ?? []).reduce((d, x) => d + x.valor, 0), 0);
      return s + (lucroVend * vd.comissao_pct) / 100;
    }, 0);
    const lucroLiq = lucroV + saldoG - comissoes;
    return { faturamento: fat, custo_total: custo, lucro_liquido: lucroLiq, comissoes, qtd_vendas: vendidosM.length };
  }

  const mesesComDados = Array.from(new Set([
    ...veiculos.filter((v) => v.data_venda).map((v) => v.data_venda!.slice(0, 7)),
    ...itensGeral.filter((i) => i.data).map((i) => i.data.slice(0, 7)),
    mesAtualStr,
  ])).sort((a, b) => a.localeCompare(b)).slice(-12);

  const serie = mesesComDados.map((m) => {
    const fech = fechamentos.find((f) => f.mes === m);
    const live = calcMes(m);
    return {
      label: labelMes(m),
      faturamento:   fech?.faturamento   ?? live.faturamento,
      custo_total:   fech?.custo_total   ?? live.custo_total,
      lucro_liquido: fech?.lucro_liquido ?? live.lucro_liquido,
      comissoes:     fech?.comissoes     ?? live.comissoes,
      margem:        (fech?.faturamento ?? live.faturamento) > 0
        ? ((fech?.lucro_liquido ?? live.lucro_liquido) / (fech?.faturamento ?? live.faturamento)) * 100
        : 0,
      ao_vivo: m === mesAtualStr && !fechamentos.find((f) => f.mes === m),
    };
  });

  // Ranking all-time
  const rankMap = new Map<string, { nome: string; qtd: number; faturamento: number; comissao: number }>();
  veiculos.filter((v) => v.status_venda === "VENDIDO" && v.vendedor_id).forEach((v) => {
    const vd = vendedores.find((x) => x.id === v.vendedor_id);
    if (!vd) return;
    const prev = rankMap.get(vd.id) ?? { nome: vd.nome, qtd: 0, faturamento: 0, comissao: 0 };
    const lucroV = (v.preco_venda_final ?? 0) - (v.preco_compra ?? 0) - (v.despesas ?? []).reduce((s, d) => s + d.valor, 0);
    rankMap.set(vd.id, { nome: vd.nome, qtd: prev.qtd + 1, faturamento: prev.faturamento + (v.preco_venda_final ?? 0), comissao: prev.comissao + lucroV * vd.comissao_pct / 100 });
  });
  const ranking = Array.from(rankMap.values()).sort((a, b) => b.faturamento - a.faturamento);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-[#f4f4f2] rounded-[2.5rem] w-full max-w-5xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-8 py-5 bg-white border-b border-gray-100 flex-shrink-0">
          <div>
            <p className="text-sm font-black uppercase italic tracking-tight text-gray-900">Painel Financeiro</p>
            <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400 mt-0.5">Histórico e tendências</p>
          </div>
          <button onClick={onClose} className="w-9 h-9 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center transition-colors">
            <X size={14} className="text-gray-600" />
          </button>
        </div>

        {/* Conteúdo */}
        <div className="overflow-y-auto flex-1 p-6 space-y-6">

          <VendasGraficos serie={serie} />

          {/* Ranking de vendedores */}
          {ranking.length > 0 && (
            <div className="bg-white rounded-[2rem] border border-gray-100 p-6">
              <p className="text-xs font-black uppercase italic tracking-tight text-gray-900 mb-5">Ranking de Vendedores — acumulado total</p>
              <table className="w-full">
                <thead>
                  <tr>
                    {["#", "Vendedor", "Vendas", "Faturamento", "Comissão"].map((h) => (
                      <th key={h} className="text-left text-[8px] font-black uppercase tracking-widest text-gray-400 pb-3 pr-4">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ranking.map((v, i) => (
                    <tr key={v.nome} className="border-t border-gray-50">
                      <td className="py-3 pr-4">
                        <span className={`w-6 h-6 rounded-lg flex items-center justify-center text-[10px] font-black ${i === 0 ? "bg-amber-400 text-white" : i === 1 ? "bg-gray-300 text-gray-700" : i === 2 ? "bg-orange-300 text-white" : "bg-gray-100 text-gray-500"}`}>{i + 1}</span>
                      </td>
                      <td className="py-3 pr-4 font-black text-sm text-gray-900">{v.nome}</td>
                      <td className="py-3 pr-4 text-sm font-bold text-gray-600">{v.qtd}</td>
                      <td className="py-3 pr-4 text-sm font-bold text-gray-700">{fmt(v.faturamento)}</td>
                      <td className="py-3">
                        <span className="px-3 py-1 bg-green-50 border border-green-100 rounded-xl text-[10px] font-black text-green-700">{fmt(v.comissao)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
