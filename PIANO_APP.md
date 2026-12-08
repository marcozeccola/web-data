# Piano: "Dove vado oggi o domani?" — consigli di gite scialpinistiche

Applicazione web che, per oggi e domani, ordina gli itinerari scialpinistici di Piemonte e
Valle d'Aosta in base a qualità della neve attesa, pericolo valanghe, meteo e affollamento.

## 1. Cosa c'è già (analisi)

| Risorsa | Stato | Uso nell'app |
|---|---|---|
| Itinerari Gulliver | 3.052 itinerari nelle 40 micro-zone AINEVA (coordinate di partenza, quota partenza/vetta, dislivello, esposizione, difficoltà, tipo di terreno) | Gli oggetti da consigliare |
| Relazioni Gulliver | 6.055 relazioni italiane (2024/25, 2025/26, inizio 2026/27): neve in alto/in basso (10 categorie, compilate al 100%), voto 1-5 (94%), quota neve (80%), osservazioni valanghe | Etichette per il modello neve, osservazioni recenti, affollamento |
| Bollettini AINEVA | CAAML v6: grado per fascia di quota, problemi valanghivi con esposizioni e quote, tendenza | Pericolo per itinerario (quota + esposizione) |
| Meteo Open-Meteo | Archivio giornaliero per zona a 2000 m + funzione `weather_features` | Ingressi del modello neve e del modello pericolo |
| Modello pericolo oltre il bollettino (`train_horizon.py`) | Accuratezza 0,82 a +1 giorno con previsione meteo corretta | Stima del grado di domani quando il bollettino ufficiale non è ancora uscito |
| Correzione delle previsioni (`results/horizon_bias_correction.csv`) | Per zona e giorno di anticipo | Applicata alle previsioni meteo in tempo reale |

Cosa manca: il **modello di qualità della neve** (domanda di ricerca 3), la **classifica**
(parte 5 dell'idea di progetto), i dati in tempo reale e l'interfaccia.

Osservazioni dai dati che guidano il progetto:

- Il voto medio dipende molto dal tipo di neve: polverosa 4,10, primaverile 3,88, farinosa compatta 3,62,
  crosta portante 3,48, crosta da vento 2,83, bagnata 2,78, crosta non portante 2,69. È una scala di qualità già pronta.
- L'affollamento è molto concentrato: 1.237 itinerari hanno almeno una relazione, la mediana è 2, il massimo 85;
  il 57% delle relazioni è di sabato o domenica. Molti itinerari condividono il parcheggio (763 punti di partenza).
- La quota neve mediana riportata va da 1.300 m (gennaio) a 2.100 m (maggio): serve per scartare le gite con troppo portage.
- Dati sporchi da pulire: dislivelli di 0 o di oltre 2.500 m, quota vetta sotto la partenza.

## 2. Architettura

Nessuna dipendenza nuova: Python dell'ambiente `avalanche` + pagina statica (Leaflet da CDN, JavaScript semplice).

```
src/train_snow.py     allena e valuta il modello neve                -> results/snow_*.csv, models/
src/app_update.py     scarica bollettino, meteo, ultime relazioni;
                      calcola i punteggi di ogni itinerario            -> web/data/*.json
src/app_serve.py      serve web/ in locale e aggiorna i dati se vecchi
web/                  index.html, app.js, style.css (statici: pubblicabili su GitHub Pages)
```

La pagina è statica e fa filtri e pesi nel browser; i dati si aggiornano rilanciando `app_update.py`
(a mano, dal server locale, o da una GitHub Action giornaliera).

## 3. Punteggio di un itinerario per un giorno

1. **Pericolo valanghe: è un filtro, non un voto** (come nell'idea di progetto). Grado del bollettino
   alla quota dell'itinerario; segnalazione se esposizione e quota ricadono nel problema valanghivo.
   L'utente sceglie il grado massimo accettato. Se il bollettino di domani non è ancora uscito si usa
   la stima del modello, mai inferiore all'ultimo grado pubblicato, indicata chiaramente come stima.
2. **Qualità della neve** (peso maggiore): modello allenato sulle relazioni (meteo dei giorni precedenti,
   esposizione, quota, periodo) combinato con le relazioni recenti di itinerari vicini e simili,
   scontate se nel frattempo ha nevicato, piovuto o fatto caldo.
3. **Meteo del giorno**: sole/nuvolosità, vento, precipitazioni, temperatura in quota.
4. **Innevamento alla partenza**: penalità se la partenza è molto sotto la quota neve stimata.
5. **Affollamento**: relazioni per stagione dell'itinerario e del suo parcheggio, quota di weekend,
   relazioni degli ultimi giorni. Tre modalità: evita gite affollate / indifferente / preferisco gite frequentate.

Filtri: dislivello min-max, difficoltà, grado di pericolo massimo, zona/regione, esposizione, quota di partenza.

## 4. Valutazione (utile anche per la relazione)

- Modello neve: allenato su 2024/25, provato su 2025/26; errore sul voto contro "predire sempre la media".
- Classifica: precision@k e nDCG sui giorni della stagione di test (gli itinerari consigliati sono quelli
  dove la gente ha poi trovato neve buona?).

## 5. Limiti dichiarati nell'app

- Scala regionale: il bollettino descrive una zona, non un pendio. Non sostituisce il bollettino ufficiale né le decisioni sul terreno.
- Le relazioni sono distorte verso le giornate buone.
- Testi delle relazioni Gulliver mai ripubblicati: solo conteggi, categorie e link alla pagina originale.
- Download da Gulliver sempre lento (una richiesta ogni 5 secondi, poche pagine).

## 6. Fasi

1. Modello neve + valutazione.
2. Aggiornamento dati in tempo reale e punteggi → JSON.
3. Interfaccia (mappa + lista + filtri).
4. Verifica end-to-end e sezione nel README.
