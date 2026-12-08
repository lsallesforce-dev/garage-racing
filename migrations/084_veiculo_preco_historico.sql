-- 084: Histórico de preço do veículo (08/12/2026).
--
-- Motivo: B.O. da S10 LS SYP-7H96 na APROVE — ninguém sabia quando o preço caiu
-- de R$ 165.990 pra R$ 159.990; o cadastro só guardava o valor atual.
--
-- Um trigger no banco grava TODA mudança de preco_sugerido (preço anunciado) e
-- preco_de (o "De" da oferta), venha de onde vier (painel, assistente do
-- gerente, integração, SQL). Quem salvou: o /api/veiculo/patch preenche
-- veiculos.preco_alteracao_autor no mesmo UPDATE; o trigger copia pro histórico
-- e zera a coluna. Sem autor = alterado pelo sistema/integração.
--
-- Sem FK pra veiculos de propósito: carro apagado (a Carmatti apaga os
-- vendidos) não leva o histórico junto, e o trigger roda no BEFORE INSERT.

CREATE TABLE IF NOT EXISTS veiculo_preco_historico (
  id           bigserial PRIMARY KEY,
  veiculo_id   uuid        NOT NULL,
  user_id      uuid        NOT NULL,
  campo        text        NOT NULL,          -- 'preco_sugerido' | 'preco_de'
  valor_antigo numeric,
  valor_novo   numeric,
  autor        text,                          -- e-mail de quem salvou; NULL = sistema
  alterado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS veiculo_preco_historico_veiculo_idx
  ON veiculo_preco_historico (veiculo_id, alterado_em DESC);

-- Só o servidor (service role) lê/escreve; a tela consulta pela API.
ALTER TABLE veiculo_preco_historico ENABLE ROW LEVEL SECURITY;

ALTER TABLE veiculos ADD COLUMN IF NOT EXISTS preco_alteracao_autor text;

CREATE OR REPLACE FUNCTION registrar_preco_veiculo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.preco_sugerido IS NOT NULL THEN
      INSERT INTO veiculo_preco_historico (veiculo_id, user_id, campo, valor_antigo, valor_novo, autor)
      VALUES (NEW.id, NEW.user_id, 'preco_sugerido', NULL, NEW.preco_sugerido, NEW.preco_alteracao_autor);
    END IF;
    IF NEW.preco_de IS NOT NULL THEN
      INSERT INTO veiculo_preco_historico (veiculo_id, user_id, campo, valor_antigo, valor_novo, autor)
      VALUES (NEW.id, NEW.user_id, 'preco_de', NULL, NEW.preco_de, NEW.preco_alteracao_autor);
    END IF;
  ELSE
    IF NEW.preco_sugerido IS DISTINCT FROM OLD.preco_sugerido THEN
      INSERT INTO veiculo_preco_historico (veiculo_id, user_id, campo, valor_antigo, valor_novo, autor)
      VALUES (NEW.id, NEW.user_id, 'preco_sugerido', OLD.preco_sugerido, NEW.preco_sugerido, NEW.preco_alteracao_autor);
    END IF;
    IF NEW.preco_de IS DISTINCT FROM OLD.preco_de THEN
      INSERT INTO veiculo_preco_historico (veiculo_id, user_id, campo, valor_antigo, valor_novo, autor)
      VALUES (NEW.id, NEW.user_id, 'preco_de', OLD.preco_de, NEW.preco_de, NEW.preco_alteracao_autor);
    END IF;
  END IF;
  NEW.preco_alteracao_autor := NULL;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS veiculos_preco_historico ON veiculos;
CREATE TRIGGER veiculos_preco_historico
  BEFORE INSERT OR UPDATE ON veiculos
  FOR EACH ROW EXECUTE FUNCTION registrar_preco_veiculo();

-- Ponto de partida: o preço de hoje de cada carro, pra primeira mudança ter
-- com o que comparar. Não inventa passado.
INSERT INTO veiculo_preco_historico (veiculo_id, user_id, campo, valor_antigo, valor_novo, autor)
SELECT id, user_id, 'preco_sugerido', NULL, preco_sugerido, 'início do histórico'
FROM veiculos WHERE preco_sugerido IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM veiculo_preco_historico h WHERE h.veiculo_id = veiculos.id);
INSERT INTO veiculo_preco_historico (veiculo_id, user_id, campo, valor_antigo, valor_novo, autor)
SELECT id, user_id, 'preco_de', NULL, preco_de, 'início do histórico'
FROM veiculos WHERE preco_de IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM veiculo_preco_historico h WHERE h.veiculo_id = veiculos.id AND h.campo = 'preco_de');
