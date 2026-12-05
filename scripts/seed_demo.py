"""Cria uma clínica de demonstração com dados fictícios (para apresentar a clientes).

Uso:  .venv\\Scripts\\python scripts\\seed_demo.py
Login da demonstração: demo@clinica.test / demo1234 (troque em DEMO_EMAIL / DEMO_PASSWORD).
"""
import os
import random
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from app import db  # noqa: E402
from app.main import app  # noqa: E402

EMAIL = os.getenv("DEMO_EMAIL", "demo@clinica.test")
PASSWORD = os.getenv("DEMO_PASSWORD", "demo1234")
rnd = random.Random(42)

FIRST = ["Ana", "Beatriz", "Camila", "Daniela", "Eduarda", "Fernanda", "Gabriela", "Helena", "Isabela", "Juliana",
         "Larissa", "Mariana", "Natália", "Patrícia", "Renata", "Sabrina", "Tatiana", "Vanessa", "Carla", "Luana",
         "Marcos", "Rodrigo", "Paula", "Aline", "Bruna", "Cristina", "Débora", "Elaine", "Flávia", "Priscila",
         "Lucas", "Simone", "Viviane", "Raquel", "Letícia", "Joana"]
LAST = ["Silva", "Souza", "Oliveira", "Santos", "Lima", "Pereira", "Costa", "Almeida", "Ferreira", "Rodrigues",
        "Martins", "Barbosa", "Ribeiro", "Carvalho", "Gomes", "Araújo"]


def phone() -> str:
    return f"(11) 9{rnd.randint(1000, 9999)}-{rnd.randint(1000, 9999)}"


def main():
    with TestClient(app) as c:
        r = c.post("/api/auth/signup", json={"clinic_name": "Clínica Bella Pele (demonstração)",
                                             "name": "Dra. Camila Rocha", "email": EMAIL, "password": PASSWORD})
        if r.status_code == 409:
            print(f"Já existe uma conta {EMAIL}. Apague o banco (crm.db) para recriar a demonstração.")
            return
        r.raise_for_status()
        me = c.get("/api/me").json()
        today = date.fromisoformat(me["today"])
        pros = me["professionals"]
        c.put(f"/api/professionals/{pros[0]['id']}", json={"name": "Dra. Camila Rocha", "specialty": "Dermatologista", "color": "#6d4aff"})
        c.post("/api/professionals", json={"name": "Dr. Rafael Lima", "specialty": "Cirurgião plástico", "color": "#0ea5a4"})
        c.post("/api/professionals", json={"name": "Juliana Alves", "specialty": "Esteticista", "color": "#f59e0b"})
        c.post("/api/users", json={"name": "Recepção Bella Pele", "email": "recepcao@clinica.test", "role": "recepcao", "password": PASSWORD})
        me = c.get("/api/me").json()
        pros = me["professionals"]
        procs = {p["name"]: p for p in me["procedures"]}
        doctors = {"Toxina botulínica": pros[0], "Preenchimento labial": pros[1], "Bioestimulador de colágeno": pros[0],
                   "Limpeza de pele": pros[2], "Peeling químico": pros[2], "Avaliação": pros[0]}
        sources = ["Instagram", "Facebook/Instagram Ads", "Google", "Indicação", "WhatsApp", "Site"]
        names = rnd.sample([f"{f} {l}" for f in FIRST for l in LAST], 46)
        busy: set = set()

        def slot(day: date, pro_id: int) -> str:
            for _ in range(40):
                h = rnd.choice([8, 9, 10, 11, 13, 14, 15, 16, 17, 18])
                m = rnd.choice([0, 30])
                key = (day, pro_id, h)
                if key not in busy:
                    busy.add(key)
                    return f"{day.isoformat()}T{h:02d}:{m:02d}"
            raise RuntimeError("agenda cheia")

        def book(pid, proc_name, day, status=None, kind="procedimento"):
            pro = doctors[proc_name]
            r = c.post("/api/appointments", json={"patient_id": pid, "professional_id": pro["id"],
                                                  "procedure_id": procs[proc_name]["id"], "kind": kind,
                                                  "starts_at": slot(day, pro["id"])})
            if r.status_code != 200:
                return None
            if status:
                c.post(f"/api/appointments/{r.json()['id']}/status", json={"status": status})
            return r.json()["id"]

        def patient(name, stage="novo", **kw):
            bd = kw.pop("birth_date", None) or date(rnd.randint(1970, 2002), rnd.randint(1, 12), rnd.randint(1, 28)).isoformat()
            return c.post("/api/patients", json={"name": name, "phone": phone(), "source": rnd.choice(sources),
                                                 "stage": stage, "birth_date": bd, "consent_lgpd": True, **kw}).json()["id"]

        treat_names = ["Toxina botulínica", "Preenchimento labial", "Bioestimulador de colágeno", "Limpeza de pele", "Peeling químico"]
        i = 0
        # leads novos e em contato
        for _ in range(7):
            patient(names[i], "novo", interest=rnd.choice(treat_names)); i += 1
        for _ in range(5):
            pid = patient(names[i], "contato", interest=rnd.choice(treat_names)); i += 1
            c.post(f"/api/patients/{pid}/notes", json={"kind": "whatsapp", "text": "Enviou dúvidas sobre valores; mandei tabela."})
        # avaliações marcadas nesta semana e na próxima
        for k in range(6):
            pid = patient(names[i], "contato", interest=rnd.choice(treat_names)); i += 1
            book(pid, "Avaliação", today + timedelta(days=k % 5 + (0 if k < 3 else 1)), "confirmado" if k % 2 else None, kind="avaliacao")
        # avaliados (compareceram, ainda não fecharam)
        for k in range(4):
            pid = patient(names[i], "contato", interest=rnd.choice(treat_names)); i += 1
            book(pid, "Avaliação", today - timedelta(days=k + 2), "compareceu", kind="avaliacao")
        # perdidos
        for reason in ["Preço", "Não respondeu", "Escolheu outra clínica", "Só pesquisando", "Preço"]:
            pid = patient(names[i], "contato", interest=rnd.choice(treat_names)); i += 1
            c.post(f"/api/patients/{pid}/stage", json={"stage": "perdido", "lost_reason": reason})
        # pacientes com histórico (fechados)
        for k in range(14):
            bd = None
            if k < 3:  # aniversariantes da semana
                bd = date(rnd.randint(1975, 1998), (today + timedelta(days=k * 2)).month, (today + timedelta(days=k * 2)).day).isoformat()
            pid = patient(names[i], "contato", birth_date=bd); i += 1
            proc = rnd.choice(treat_names)
            if k < 4:  # retorno chegando (toxina há ~4 meses)
                proc = "Toxina botulínica"
                ago = procs[proc]["return_days"] - rnd.randint(-3, 5)
            elif k < 7:  # sumidos
                ago = rnd.randint(200, 420)
            else:
                ago = rnd.randint(3, 60)
            book(pid, proc, today - timedelta(days=ago), "compareceu")
            if k >= 7 and rnd.random() < .5:
                book(pid, rnd.choice(treat_names), today - timedelta(days=rnd.randint(1, 25)), "compareceu")
            if k >= 9:  # já têm o próximo horário
                book(pid, rnd.choice(treat_names), today + timedelta(days=rnd.randint(0, 6)), rnd.choice([None, "confirmado"]))
        # uma falta e um cancelamento na semana
        for st in ("faltou", "cancelado"):
            pid = patient(names[i], "contato", interest="Limpeza de pele"); i += 1
            book(pid, "Limpeza de pele", today - timedelta(days=1), st)

        # espalha as datas de cadastro nos últimos 60 dias (para o painel ficar realista)
        with db.conn() as con:
            # lembretes antigos já teriam sido tratados pela equipe
            con.execute("UPDATE followups SET status = 'feito', done_at = ? WHERE due_date < ?",
                        (datetime.utcnow().isoformat(timespec="seconds"), (today - timedelta(days=3)).isoformat()))
            for r in db.rows(con.execute("SELECT id, stage FROM patients")):
                back = rnd.randint(0, 6) if r["stage"] == "novo" else rnd.randint(5, 60)
                ts = (datetime.utcnow() - timedelta(days=back, hours=rnd.randint(0, 10))).isoformat(timespec="seconds")
                con.execute("UPDATE patients SET created_at = ?, stage_changed_at = CASE WHEN stage_changed_at > ? "
                            "THEN stage_changed_at ELSE ? END WHERE id = ?", (ts, ts, ts, r["id"]))
                if r["stage"] == "novo":
                    con.execute("UPDATE patients SET stage_changed_at = ? WHERE id = ?", (ts, r["id"]))
    print(f"Demonstração criada: {i} pacientes. Login: {EMAIL}")


if __name__ == "__main__":
    main()
