# CRM para clínicas médicas e estéticas

Sistema web para a clínica acompanhar o paciente do primeiro contato até o retorno: **funil de leads, agenda, ficha do paciente e pós-venda**. Várias clínicas usam o mesmo servidor, cada uma só vê os próprios dados.

## O que faz

**Funil de leads** (quadro estilo Kanban)
- Etapas: Novo lead → Em contato → Avaliação agendada → Compareceu → Paciente (fechou) → Perdido.
- Arrastar e soltar entre colunas. Ao marcar como perdido, pede o **motivo** (vira relatório).
- O lead **avança sozinho**: agendou → "Avaliação agendada"; compareceu à avaliação → "Compareceu"; fez procedimento → "Paciente".
- Cartão mostra interesse, origem, dias parado na etapa (em vermelho se esfriando) e botão de WhatsApp com mensagem pronta.

**Agenda**
- Visão **semana** ou **dia por profissional** (colunas lado a lado), cor por profissional.
- Clique num horário vazio para agendar; dá para cadastrar o paciente ali mesmo.
- Bloqueia **conflito de horário** do mesmo profissional.
- Status: agendado, confirmado, compareceu, faltou, cancelado. Botão "Pedir confirmação" abre o WhatsApp com a mensagem pronta.
- **Compareceu** num procedimento: registra o procedimento e o valor na ficha e cria os lembretes de **retorno** e de **pós-procedimento**. Desfazer remove os dois.

**Ficha do paciente**
- Dados cadastrais, origem e campanha, consentimento **LGPD**.
- **Anamnese** (alergias, gestante, anticoagulante, isotretinoína, queloide…). Itens marcados aparecem como **alerta** no topo da ficha.
- Histórico (anotações, ligações, mudanças de etapa, agendamentos), procedimentos realizados com valores, agenda e **fotos antes/depois** com comparação lado a lado.
- Exclusão definitiva do paciente e das fotos (pedido do titular pela LGPD), só para administradores.

**Retornos e pós-venda** (tarefas do dia)
- Confirmar os agendamentos de amanhã.
- Retornos vencendo (o intervalo vem do procedimento: toxina 120 dias, preenchimento 270…) e contato pós-procedimento.
- Aniversariantes da semana.
- Pacientes **sumidos** (sem procedimento há X dias e sem horário marcado).
- Cada item tem WhatsApp com texto pronto (editável em Ajustes) e botões Feito / Adiar 7 dias.

**Painel**: novos leads, conversão, agendamentos, comparecimento e taxa de faltas, faturamento, ticket médio, origem dos leads × fechamentos × faturamento, procedimentos mais vendidos e motivos de perda.

**Ajustes** (administrador): procedimentos (duração, preço, intervalo de retorno), profissionais, equipe com perfis (administrador, recepção, profissional), mensagens de WhatsApp, origens, motivos de perda e chave de integração.

## Rodar localmente

Requer Python 3.10+.

```powershell
cd crm-clinicas
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python scripts\seed_demo.py      # opcional: clínica de demonstração com dados fictícios
uvicorn app.main:app --port 8100
```

Abra http://localhost:8100. Sem a demonstração, clique em **Criar conta** para cadastrar a primeira clínica. A demonstração usa o login `demo@clinica.test` / `demo1234`, que pode ser trocado com `DEMO_EMAIL` e `DEMO_PASSWORD`.

Testes: `pip install pytest httpx` e depois `python -m pytest -q`.

## Receber leads automaticamente (chatbot, site, anúncios)

Cada clínica tem uma chave em **Ajustes → Integração**. Telefones já cadastrados não duplicam: o contato vira uma anotação no histórico, e o lead perdido que volta a falar reaparece como "Novo lead".

```http
POST /api/public/leads
X-Api-Key: <chave da clínica>
Content-Type: application/json

{"name": "Maria Souza", "phone": "11999998888", "source": "WhatsApp", "campaign": "Botox Dezembro", "interest": "Toxina botulínica"}
```

Assim o chatbot de WhatsApp (`../chatbot-whatsapp`) pode mandar cada conversa nova direto para o funil da clínica.

## Publicar (Railway ou similar)

| Variável | Para que serve |
|---|---|
| `DATABASE_URL` | PostgreSQL. Se existir, é usado no lugar do SQLite; as tabelas são criadas sozinhas. |
| `UPLOAD_DIR` | Pasta das fotos. **Use um volume persistente**, senão as fotos somem a cada deploy. |
| `COOKIE_SECURE=true` | Em produção com HTTPS. |
| `ALLOW_SIGNUP=false` | Desliga o "Criar conta" público. Use se você mesmo cadastra as clínicas. |
| `DB_PATH` | Caminho do SQLite (padrão `crm.db` na pasta do projeto). |

O `Procfile` já tem o comando de início.

## Estrutura

```
app/main.py     API: login, pacientes, funil, agenda, procedimentos, retornos, painel, integração
app/db.py       banco (SQLite ou PostgreSQL) e tabelas, todas com clinic_id
app/auth.py     senhas (PBKDF2), sessões por cookie e perfis
static/         interface (HTML, CSS e JavaScript, sem build)
scripts/seed_demo.py   clínica de demonstração
tests/test_api.py      testes da API, incluindo o isolamento entre clínicas
```

## Próximos passos sugeridos
- Envio automático pela WhatsApp Cloud API (lembrete da véspera, retornos) com templates aprovados pela Meta, reaproveitando o `chatbot-whatsapp`.
- Prontuário/evolução clínica com assinatura e termo de consentimento por procedimento (PDF).
- Financeiro: formas de pagamento, parcelamento, pacotes de sessões e comissão por profissional.
- Link público de agendamento online, limite de tentativas no login e trilha de auditoria de quem abriu cada ficha.
- Fotos em armazenamento de objetos (S3/R2) em vez de disco.
