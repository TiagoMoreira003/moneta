# Changelog

Alterações da Moneta por versão.

## 0.2.0 (2026-12-01)

### Adicionado

- **Duas corretoras.** A Interactive Brokers (relatório Flex, só leitura) junta-se à Trading 212. Investimentos mostra as duas juntas ou cada uma à parte, e as posições que estão nas duas aparecem numa só linha, com o detalhe "Onde está".
- **Rentabilidade real.** Um cartão novo em Investimentos com a taxa anual (TIR), que conta quanto tempo cada euro esteve investido.
  - **Conta toda:** os depósitos contra o valor de hoje, com o dinheiro parado e os juros incluídos.
  - **Só o investido:** as compras, vendas e dividendos, sem o dinheiro parado.
  - **Comparação com um índice:** em ambas as vistas, o mesmo dinheiro nos mesmos dias no Mundo (VWCE) ou no S&P 500 (SXR8).
- **Calendário de dividendos.** Uma secção nova em Investimentos com o que recebeste nos últimos 12 meses e uma estimativa para os próximos 12, mês a mês, com o bruto e a retenção de cada pagamento. A estimativa usa o último valor por ação × as ações que tens hoje.
- **Assistente com ferramentas.** O assistente lê os teus dados e faz contas (IRS dos dividendos, dedução do PPR, projeções) num ciclo local, em vez de responder só a partir de um resumo.

### Alterado

- **Cartão de dividendos da Visão geral.** Passa a dizer quanto recebeste, quanto esperas receber e os 3 próximos pagamentos, com uma ligação para o calendário.
- **Gráfico dos Objetivos.** O histórico tem sempre o seu espaço no gráfico, mesmo quando o prazo está a anos de distância, e "hoje" fica no dia certo.
- **Janela Histórico dos Objetivos.** Mostra a evolução do valor, de onde vem o dinheiro e as alterações em linguagem simples.
- **Histórico da Trading 212.** Guarda também os depósitos, levantamentos e compras, por isso é lido outra vez na primeira abertura depois de atualizares (pode demorar um minuto).

### Corrigido

- **Aviso falso "Atribuíste 0 € a mais"** nos Objetivos, quando a repartição batia certo com o dinheiro livre ao cêntimo.
- **Imposto sobre juros.** A estimativa de IRS conta só os juros, mesmo agora que o histórico também guarda depósitos.

## 0.1.0 (2026-11-27)

Primeira versão: património líquido, investimentos da Trading 212, estimativa de IRS, PPR, objetivos, assistente e recursos, numa app local.
