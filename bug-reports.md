# Bug Reports

Tre sezioni:
1. **Da correggere**: bug ancora aperti.
2. **Corretti, da testare**: corretti, da provare da noi. Claude può spostare qui un bug quando lo corregge.
3. **Corretti e verificati**: provati da noi. Solo noi spostiamo qui un bug, Claude mai.

---

## 1. Da correggere

### Duello
- [ ] **Declare a Type blocca il duello online**: Grave. La risposta contiene un BigInt e il controllo dei messaggi la scarta: l'avversario non la riceve e il duello si ferma. Si fermano anche gli spettatori, e chi trasmette può perdere il pannello della rivincita (`src/net/guard.js:58`, `src/net/spectate.js:113`).
- [ ] **Timeout diverso tra i due giocatori**: Grave. Con un'evocazione o un'attivazione fatta di più prompt e quasi tutto il tempo consumato, i due client calcolano il timer in modo diverso e possono non concordare su chi ha perso per tempo (`src/duel/session.js:245`).
- [ ] **La finestra di catena nomina carte coperte**: Grave. Il testo usa la board non censurata: compaiono il nome del mostro coperto attaccato e quello delle carte bandite coperte (`src/ui/duel/chain-context.js:47`, `src/ui/duel/view.js:63`).
- [ ] **Conferme private del Deck visibili all'altro giocatore**: quando un effetto fa guardare in privato carte del Deck, log e animazione le mostrano anche all'altro giocatore (`src/ui/duel/view.js:1067`).
- [ ] **Carte bandite coperte visibili nella finestra di scelta**: se un effetto fa scegliere tra le carte bandite coperte dell'avversario, la finestra ne mostra la faccia (`src/ui/duel/prompts.js:71`).
- [ ] **Vincitore sbagliato lasciando la schermata finale**: se il vincitore esce mentre il client dell'altro sta ancora finendo le animazioni, può risultare sconfitto (`src/duel/session.js:321`, `src/ui/duel/view.js:1267`).
- [ ] **Rese contemporanee con vincitori opposti**: se i due giocatori si arrendono quasi nello stesso istante, ognuno vede l'altro come vincitore (`src/duel/session.js:615`).
- [ ] **Script non scaricato, regole diverse**: se il download dello script di una carta fallisce per uno solo dei giocatori, le mosse legali cambiano ma il checksum resta uguale: la differenza non viene segnalata (`src/duel/worker.js:34`, `src/duel/session.js:373`).
- [ ] **Master Rule 3: zone Pendulum nascoste**: quando si piazza la prima scala le due zone da scegliere sono nascoste (`display: none`) (`src/core/zones.js:11`).
- [ ] **Master Rule 3: zone Pendulum sovrapposte in Test Duel**: le zone Pendulum dei due giocatori stanno nelle stesse celle e quelle del giocatore in basso prendono tutti i clic (`src/ui/duel/board.js:79`).
- [ ] **Life Points iniziali mostrati come 8000**: con LP iniziali diversi (es. Speed Duel, 4000) si vede 8000 finché gli LP non cambiano (`src/ui/duel/view.js:294`).
- [ ] **Segnalini che si accumulano**: i badge dei segnalini si aggiungono a ogni ridisegno e restano anche quando la carta lascia il campo (`src/ui/duel/board.js:164`).
- [ ] **Rivincita di un duello singolo con il side**: la rivincita di un duello singolo apre il side editor per "Game 1" (`src/ui/play.js:579`, `src/duel/series.js:17`).

### Online
- [ ] **Lunga attesa dopo l'uscita dell'avversario**: se l'avversario chiude la scheda durante il side, l'altro resta su "Starting the rematch…" fino a 15 minuti (`src/ui/play.js:720`, `src/net/match.js:164`).
- [ ] **No Deck building limits non funziona online**: l'opzione viene persa nell'invio delle impostazioni: i mazzi fuori limite, compresi quelli da draft, sono rifiutati (`src/net/guard.js:88`, `src/net/match.js:196`).
- [ ] **Connessioni che sopravvivono a Back**: stanze e inviti manuali non si chiudono uscendo o allo scadere del tempo: una connessione in ritardo apre un duello sopra la schermata in cui ci si trova (`src/ui/play.js:760`).
- [ ] **Doppia ricerca in Find a Duel**: con un doppio clic mentre la scena si carica partono due ricerche, e la prima non si può più chiudere (`src/ui/play.js:1022`).
- [ ] **Dati iniziali troppo grandi**: carte personalizzate, sleeve, gemme, disegno del Moai e banlist personalizzata insieme possono superare il limite del messaggio iniziale, e la partita non parte (`src/net/match.js:196`, `src/data/custom-cards.js:287`).
- [ ] **Fotocamera e microfono accesi dopo la chiusura**: se il permesso arriva dopo aver chiuso New profile (o annullato), fotocamera e microfono restano attivi fino al ricaricamento (`src/ui/random-seed.js:92`, `src/net/trng.js:249`).

### Tornei
- [ ] **Un ritiro dopo il taglio rifà il tabellone**: Grave. Le teste di serie si ricalcolano a ogni ritiro: se un giocatore del top cut preme Drop, le partite già giocate vengono assegnate ad altri e può cambiare il campione (`src/tour/logic.js:316`).
- [ ] **Rivincita che sostituisce il risultato**: dopo una partita di torneo finita, una rivincita accettata da entrambi ne sostituisce il risultato (`src/ui/tournaments.js:555`, `src/ui/play.js:579`).
- [ ] **Pareggio in una partita singola**: un duello di torneo al meglio di uno finito in pareggio diventa una sconfitta per chi esce per primo (`src/ui/play.js:588`, `src/duel/session.js:429`).
- [ ] **Partita iniziata a tempo scaduto**: nella svizzera la scadenza del turno non si ricontrolla dopo il side: può partire un'altra partita a tempo finito (`src/ui/tournaments.js:553`, `src/ui/play.js:515`).
- [ ] **Correzione di un risultato precedente**: se cambia un risultato già accettato, il punteggio della partita successiva viene riletto con un avversario che non l'ha giocata (`src/net/tcg-tour.js:211`).
- [ ] **Spareggi con arrotondamenti**: due OMW uguali possono risultare diversi per l'arrotondamento, e il secondo spareggio viene saltato (`src/tour/logic.js:110`).
- [ ] **Bye assegnato male dopo un ritiro**: negli abbinamenti gli avversari ritirati non contano negli spareggi: può cambiare chi riceve il bye (`src/tour/logic.js:129`).
- [ ] **Ritirato abbinato nel turno nuovo**: se il turno successivo comincia mentre un giocatore conferma il ritiro, viene abbinato lo stesso senza una resa registrata (`src/ui/tournaments.js:439`, `src/net/tcg-tour.js:163`).
- [ ] **Cambio di mazzo a cavallo della partenza**: se il torneo parte mentre si sceglie il mazzo, l'iscrizione valida viene sostituita da una scartata e tutte le partite falliscono il controllo (`src/ui/tournaments.js:291`, `src/net/tcg-tour.js:135`).
- [ ] **Side non valido accettato da Ready**: il side editor accetta divisioni non valide (es. 41 carte nel Main): l'avversario le rifiuta e la partita si chiude (`src/ui/editor.js:1012`, `src/net/tcg-tour.js:75`).

### Replay
- [ ] **Replay cancellati con lo spazio pieno**: se un salvataggio fallisce, la lista in memoria viene comunque ridotta: il salvataggio successivo cancella l'archivio (`src/data/replays.js:31`).
- [ ] **Replay persi con due schede**: una scheda aperta da prima riscrive la lista e perde i replay salvati nell'altra (`src/data/replays.js:17`).
- [ ] **Pausa che ripete una mossa**: mettendo in pausa mentre il motore risponde, la stessa mossa viene inviata due volte (`src/ui/replay.js:263`).
- [ ] **Comandi attivi durante l'analisi iniziale**: usare i comandi del replay mentre viene ancora analizzato può riavviare il motore a metà (`src/ui/replay.js:179`).
- [ ] **Previous action e Next turn bloccati**: in certi punti i due pulsanti restano sulla stessa posizione (`src/duel/duel-stats.js:95`, `src/ui/replay.js:306`).
- [ ] **Registrazione dello schermo che resta attiva**: uscendo da un replay video durante la preparazione, la cattura dello schermo continua (`src/ui/replay.js:421`, `src/ui/video-capture.js:59`).
- [ ] **Stop recording non cliccabile**: durante la riproduzione automatica del video il pulsante è visibile ma non riceve i clic (`src/styles/duel.css:610`).

### Trainer e combo
- [ ] **Esc nel deck builder butta via la combo**: Grave. Esc nel deck builder aperto da una combo chiude anche l'editor della combo: le modifiche si perdono e uno strato invisibile blocca ogni clic fino al ricaricamento (`src/ui/combos.js:1363`, `src/ui/modal.js:44`).
- [ ] **Auto-play bloccato dopo un'interruzione**: dopo una hand trap programmata Auto-play resta bloccato mentre il duello aspetta una mossa manuale: si può solo uscire (`src/duel/trainer.js:603`, `src/ui/combos.js:1626`).
- [ ] **Strict rifiuta una scelta obbligata**: se c'è una sola catena obbligatoria, Strict la rifiuta e la richiede all'infinito (`src/duel/trainer.js:484`).
- [ ] **Materiale tolto registrato di nuovo**: togliendo un materiale che non è l'ultimo scelto si registra una scelta in più, che poi non si può ripetere (`src/duel/trainer.js:837`).
- [ ] **Auto-play attiva l'effetto sbagliato**: se l'effetto registrato non è disponibile, ne attiva un altro della stessa carta e segna il passo come fatto (`src/duel/trainer.js:241`).
- [ ] **Keep only the cards used toglie carte necessarie**: una carta usata nella combo viene tolta dalla lista se ce l'ha anche l'avversario (`src/duel/trainer.js:1104`).
- [ ] **Hand trap non spostata con il passo**: trascinando un passo, la hand trap programmata resta sul vecchio numero (`src/ui/combos.js:700`).
- [ ] **Una combo malformata rompe Spreadsheets**: un codice importato con una scelta non valida viene accettato e impedisce di aprire la scheda (`src/duel/trainer.js:941`).
- [ ] **Trainer 2D: pausa senza ritorno**: chiudendo il pannello durante la pausa non si può più riprendere con mouse o tocco (`src/styles/duel.css:21`).

### Deck builder
- [ ] **Salvataggi falliti segnalati come riusciti**: Grave. Con lo spazio del browser pieno mazzi, combo, schede e board mostrano la conferma ma non sono salvati, e spariscono al ricaricamento (`src/deck/deck.js:211`).
- [ ] **Due schede si sovrascrivono**: Grave. Salvare un mazzo o una combo in una scheda annulla le modifiche ad altri mazzi o combo fatte nell'altra: nessuno ascolta l'evento `storage` (`src/deck/deck.js:211`, `src/data/sync-store.js:55`).
- [ ] **Modifiche perse accettando un invito**: accettando un invito o aprendo il link di un giocatore, il deck builder si chiude senza chiedere di salvare (`src/main.js:288`).
- [ ] **Banlist personalizzata persa**: se il salvataggio fallisce, l'editor si chiude lo stesso e le modifiche si perdono senza avviso (`src/ui/banlists.js:136`).
- [ ] **Side impossibile con il mazzo pieno**: con 15 carte nell'Extra e 15 nel Side non si può fare nessuno scambio tra i due (`src/ui/editor.js:1378`).
- [ ] **No banlist non viene ricordato**: la scelta "No banlist" torna alla prima lista ufficiale e può far togliere dei preferiti (`src/ui/editor.js:635`, `src/ui/banlists.js:31`).
- [ ] **Scorciatoie sul mazzo nascosto**: con un mazzo condiviso aperto, Ctrl+Z/C/V/S agiscono sull'editor sotto; nella raccolta carte Ctrl+Z non fa niente (`src/ui/editor.js:715`, `src/ui/deck-share.js:115`).
- [ ] **Codice Omega che Helios non rilegge**: esportando un mazzo da draft con più di 15 carte nel Side, il codice viene rifiutato dall'importazione (`src/deck/deck.js:44`).

### Draft
- [ ] **Only here può cancellare l'unica copia**: Grave. Il backup del draft online non segnala mai se è fallito: scegliendo poi "Only here" si perde il draft (`src/net/tournament-store.js:116`, `src/ui/draft-online.js:340`).
- [ ] **Creazione dei pacchetti in crash**: Grave. Quando una regola di esclusione viene saltata, la riga che la scrive nel log dà errore e i pacchetti non si creano (`src/draft/packs.js:79`).
- [ ] **Formati salvati accorciati**: al ricaricamento un formato tiene solo 200 carte per sezione e 30 rarità, e il salvataggio successivo rende definitiva la perdita (`src/draft/format.js:163`).
- [ ] **Serie molto lunghe ignorate**: un risultato con 10 o più vittorie (dal meglio di 19) non entra nella classifica del draft (`src/draft/tournament.js:30`).
- [ ] **Draft su finestre desktop strette**: sotto i 900 px il dettaglio della carta si schiaccia e la raccolta viene tagliata (`src/styles/draft.css:164`).

### Carte personalizzate
- [ ] **Originale sovrascritto da una copia vecchia**: Grave. Dopo un replay o un duello con una propria carta, l'editor apre la copia della sessione e la salva sopra l'originale: note, immagine e script si perdono, anche nel backup (`src/data/custom-cards.js:172`, `src/ui/custom-cards.js:77`).
- [ ] **Una modifica più recente viene sovrascritta**: aprire una carta mentre arriva la sincronizzazione da un altro dispositivo salva sopra la versione nuova, o ripristina una carta cancellata (`src/ui/custom-cards.js:361`).
- [ ] **Autosave conferma testo non salvato**: quello che si scrive mentre un salvataggio è in corso risulta salvato, ma non lo è fino alla modifica successiva (`src/ui/custom-cards.js:62`).
- [ ] **Script cancellato dall'AI**: togliendo "Write the Lua script too" in una modifica con l'AI, lo script scritto a mano viene sostituito (`src/ui/ai-card.js:214`).
- [ ] **Versioni diverse della stessa carta**: dopo un duello o un replay due giocatori con versioni diverse dello stesso codice possono usare dati diversi (`src/net/match.js:154`).
- [ ] **Importazione annullata subito**: importando una carta già aperta nell'editor, compare la conferma ma torna la versione di prima (`src/ui/custom-cards.js:524`).
- [ ] **Note private nei codici condivisi**: il codice di condivisione contiene anche le note indicate come private (`src/ui/custom-cards.js:510`, `src/data/custom-cards.js:325`).
- [ ] **Check script non vede gli errori**: errori veri del motore (es. parametri sbagliati) risultano "loaded without errors" (`src/ui/script-editor.js:366`).
- [ ] **Script lunghi tagliati**: uno script oltre 32.000 caratteri viene tagliato, ma compare "Saved" (`src/ui/script-editor.js:41`).

### Username e card NFT
- [ ] **Reimportare il profilo cancella le 12 parole**: Grave. Importando la stessa chiave come nsec, hex o backup con password si perde l'unica copia delle parole, e con loro l'accesso ai wallet derivati (`src/net/identity.js:43`, `src/net/identity.js:100`).
- [ ] **Profilo non salvato ma utilizzabile**: se il browser rifiuta la scrittura, il profilo nuovo e il suo wallet funzionano fino al ricaricamento e poi spariscono (confermato in parte) (`src/net/identity.js:30`).
- [ ] **Change username paga e poi fallisce**: con un wallet che ha già un nome si paga il primo passo e poi il contratto rifiuta (`src/ui/username.js:111`, `src/net/names.js:308`).
- [ ] **Registrazione persa ricaricando**: se si ricarica prima della conferma del primo passo si perde il segreto, e il passo va pagato di nuovo (`src/net/names.js:203`).
- [ ] **Doppio pagamento con Update**: un secondo clic durante l'attesa invia una seconda operazione a pagamento (`src/ui/username.js:310`).
- [ ] **Wallet di Helios nascosto**: con un wallet del browser collegato non si può scegliere quello di Helios, l'unico valido per aggiornare la card (`src/ui/username.js:292`, `src/ui/wallets.js:169`).
- [ ] **Richiesta di pagamento con immagine grande**: oltre circa 14.000 caratteri di immagine il destinatario scarta la richiesta, ma chi la invia vede "Request sent" (`src/ui/username.js:157`).
- [ ] **Richieste perse da chi è offline**: dopo 24 ore offline circa metà delle richieste di pagamento non viene più letta (`src/net/social.js:299`).
- [ ] **Richiesta vecchia al posto di quella nuova**: se i messaggi arrivano in ordine diverso, resta la richiesta meno recente (`src/ui/username.js:435`).

### Amici, profilo e classifica
- [ ] **Lista amici svuotata su un browser nuovo**: Grave. Se arriva un messaggio prima della prima sincronizzazione, la lista vuota viene pubblicata sopra quella vera (`src/net/social.js:80`, `src/net/social.js:112`).
- [ ] **Amicizia che resta in attesa**: se entrambi si aggiungono senza aver ricevuto la richiesta dell'altro, chi aggiunge per secondo resta "pending" (`src/net/social.js:226`).
- [ ] **Mazzi vecchi sopra quelli nuovi**: se la lettura del backup è incompleta, un browser rimasto indietro sostituisce la copia più recente (`src/net/profile-sync.js:128`).
- [ ] **Backup rovinato da un caricamento interrotto**: un invio in più parti lasciato a metà rende illeggibile il backup precedente (`src/net/profile-sync.js:212`).
- [ ] **Ritorno a una versione precedente ignorato**: riportare un mazzo esattamente com'era prima di un ripristino mostra "Deck saved", ma la modifica viene scartata (`src/data/sync-store.js:55`, `src/net/profile-sync.js:103`).
- [ ] **Scheda pubblica svuotata**: se la lettura della propria scheda fallisce, può essere pubblicata una scheda vuota sopra quella esistente (`src/net/public-profile.js:139`).
- [ ] **Un browser vecchio annulla le modifiche alla scheda**: all'avvio ripubblica i propri valori, compresi i mazzi nascosti altrove (`src/net/public-profile.js:234`).
- [ ] **Mazzi aggiornati assenti nella scelta per la scheda**: un mazzo modificato con lo stesso nome e numero di carte non si può scegliere di nuovo (`src/ui/settings-page.js:198`).
- [ ] **Partite classificate senza doppia firma**: nelle serie classificate le partite non finali perdono lo scambio delle firme e risultano come abbandoni (`src/net/match.js:68`, `src/net/elo.js:203`).
- [ ] **Risultato valido scartato**: se un relay manda dopo una copia danneggiata, la partita valida sparisce dalla classifica (`src/net/elo.js:118`).
- [ ] **Partite vecchie fuori dalla classifica**: la classifica fa una sola richiesta da 5000 eventi, senza pagine: oltre il limite del relay si perdono partite e titoli (`src/net/elo.js:101`).

### Interfaccia
- [ ] **Reset Settings cancella preferiti e preset**: la finestra dice che mazzi e dati non sono toccati, ma si perdono preferiti e impostazioni di gioco salvate (`src/ui/settings-page.js:1020`).
- [ ] **Impostazioni annullate da un'altra scheda**: ogni modifica salva tutte le impostazioni della scheda: una rimasta aperta può riattivare, per esempio, Watch per gli amici (`src/data/settings.js:91`).
- [ ] **Barra di scelta sopra le zone in landscape**: su mobile la barra copre le zone centrali delle Magie/Trappole (confermato in parte) (`src/styles/mobile.css:226`).
- [ ] **Campo esterno che ferma il duello**: con un campo 3D importato senza animazioni di danno, il duello si interrompe al primo colpo (`src/field3d/field.js:182`).
- [ ] **Scene di matchmaking non liberate**: ogni ricerca chiusa lascia in memoria il suo contesto WebGL (`src/ui/mm-scene.js:32`).

### Strumenti
- [ ] **npm run feature annulla modifiche recenti**: spostare una voce riscrive il file letto all'avvio e perde le modifiche salvate nel frattempo (`scripts/feature.mjs:21`).

### Sicurezza e controlli
- [ ] **Risposta vuota che ferma il duello**: Grave. Un `resp` con `response: null` supera il controllo dei messaggi e fa andare in errore il motore: il duello non finisce più, il timer non protegge e in classificata chi lo riceve può solo uscire, firmando la propria sconfitta (`src/net/guard.js:37`, `src/duel/session.js:537`).
- [ ] **timeup accettato senza limite di tempo**: Grave. Un messaggio `timeup` dell'avversario chiude durante il side anche una serie senza tempo massimo, e il punteggio parziale viene registrato come risultato (`src/net/match.js:49`, `src/ui/play.js:515`).
- [ ] **Abbandono dichiarato con una sola firma**: Grave. Per la classifica basta la firma di chi lo dichiara. Chi stacca la rete prima di perdere può trasformare la sconfitta in vittoria, anche con il client normale (`src/net/elo.js:267`).
- [ ] **Partite diverse con lo stesso id**: Grave. La classifica raggruppa i risultati solo per id della partita: due chiavi qualsiasi che ne riusano uno possono far sparire la partita vera (`src/net/elo.js:272`).
- [ ] **Identità non firmata nella stanza del torneo**: Grave. Il messaggio `here` dichiara una chiave senza provarla: un altro partecipante può spacciarsi per l'avversario e farsi mandare la decklist riservata (`src/net/tcg-tour.js:385`).
- [ ] **Carte non draftate con Ctrl+V nel side**: Grave. Nel side di un draft Ctrl+V incolla anche carte che non sono nel pool, e nessun controllo successivo le ferma (`src/ui/editor.js:764`).
- [ ] **Pool chiusi pubblicati in chiaro**: Grave. Con "Closed pool" i pick e poi il mazzo finiscono lo stesso sui relay, in chiaro e con la chiave del giocatore: gli altri al tavolo possono leggerli (`src/ui/draft-table.js:44`).
- [ ] **Chiave di presenza non valida che blocca l'avvio**: Grave. Se un amico manda come chiave di presenza un valore fuori dalla curva (tutti zeri o tutti `f`), viene salvata e a ogni avvio l'app resta sulla schermata di caricamento (`src/net/social.js:228`).
- [ ] **Pacchetti del vicino leggibili nel draft online**: la copia di sicurezza dei pacchetti va in chiaro al client di un altro giocatore, che può leggerli (`src/draft/net-draft.js:137`).
- [ ] **Orario delle partite scelto da chi pubblica**: il limite di cinque partite al giorno e l'ordine della classifica usano la data scritta nell'evento (`src/net/elo.js:265`).
- [ ] **Attesa del risultato singolo saltata**: i 10 minuti per contestare un risultato di torneo partono dalla data scritta da chi lo manda: con una data vecchia vale subito (`src/net/tcg-tour.js:219`).
- [ ] **Password TURN negli inviti manuali**: il codice di invito contiene nome utente e password del server TURN personalizzato (`src/net/signaling.js:155`).
- [ ] **Attributi HTML nelle note delle carte**: il Markdown delle note permette di inserire attributi HTML in un link. Nella build la CSP blocca gli script (`src/ui/markdown.js:11`, `src/ui/custom-cards.js:285`).
- [ ] **Campo 3D con troppe particelle**: un pacchetto con conteggi enormi blocca la pagina (`src/field3d/particles.js:243`).

### Tornei a premi
- [ ] **Compenso dell'arbitro mai pagato**: Grave. L'indirizzo dell'arbitro si pubblica con un tag che nessuno scarica: la sua parte finisce ai vincitori (`src/prize/escrow-run.js:156`, `src/prize/escrow-run.js:103`).
- [ ] **Un'iscrizione mancante sposta i premi**: Grave. Se manca l'indirizzo di un piazzato, la lista si accorcia e il secondo riceve la quota del primo (`src/prize/escrow.js:322`).
- [ ] **Annullamento ignorato a torneo finito**: Grave. Se dopo l'annullamento arriva l'ultimo risultato, i rimborsi tornano a essere pagamenti dei premi (`src/prize/escrow.js:383`).
- [ ] **Pagamento non ritentato**: Grave. L'ultima firma viene segnata come fatta prima dell'invio: se l'invio fallisce non si riprova più (`src/prize/escrow.js:265`).
- [ ] **Punteggi diversi di due arbitri**: se due arbitri mandano risultati diversi nello stesso secondo, i client possono scegliere campioni diversi (`src/net/tcg-tour.js:152`).

---

## 2. Corretti, da testare

### Mobile
- [ ] **Filtri del deck builder invisibili su mobile**: ![bug_1](cardsfrommobile.jpg) da mobile (portrait e landscape) nelle schede Cards e Bookmarks i filtri aperti non apparivano (in History solo se c'erano pochi risultati). I filtri venivano schiacciati ad altezza zero dai risultati; ora su mobile hanno la loro altezza e scorrono con il pannello.
- [ ] **Barra Chain sopra la finestra di scelta**: ![bug_2](telegram-cloud-photo-size-4-5798822637428478654-y.jpg) in landscape su mobile la barra con timer e Chain copriva il titolo della finestra per scegliere una carta. Ora le finestre del duello partono sotto la barra (altezza misurata).
- [ ] **Activate coperto dall'anteprima della carta**: in mobile portrait il menu con Activate (effetti ignition) finiva sotto l'anteprima della carta in alto. Ora il menu si mette dove non la copre (sopra o sotto la carta) e comunque sta sopra l'anteprima.

### Username e card NFT
- [ ] **View my card senza scroll**: in Settings → View my card la scheda non scorreva e le carte dei mazzi in fondo restavano tagliate. Ora la finestra scorre (la scheda veniva schiacciata e tagliata invece di andare in overflow).
- [ ] **Richiesta di pagamento dello username che non arriva**: la richiesta di pagare username o card a un amico spesso andava persa: arrivava prima che la pagina fosse pronta a gestirla (il gestore parte solo dopo il controllo dello username su Ethereum) e, segnata come letta, i relay non la rimandavano più; si perdeva anche ricaricando la pagina o se la lista amici non era ancora scaricata. Ora i messaggi arrivati prima si tengono da parte, le richieste aperte si salvano nel browser e quelle di amici non ancora scaricati si rileggono dopo la sincronizzazione.
- [ ] **Account importato con la scheda del browser di prima**: importando le parole su un browser che aveva già un altro profilo, immagine, frase, colori e mazzi della scheda restavano quelli di prima e venivano pubblicati sopra la scheda dell'account; lo username non veniva ripreso finché non si ricaricava. Ora al cambio di account la scheda viene presa da quella pubblicata dall'account e lo username dal suo wallet, e Settings si ridisegna.
- [ ] **"Not enough ETH" senza dire quanto serve, e ETH richiesti troppo alti**: la finestra del conio diceva solo "Not enough ETH in this wallet to pay the gas" anche con ETH sufficienti per il costo reale, perché il prezzo del gas era quello predefinito di ethers (tetto 2 × base fee + 1 gwei di mancia): il wallet doveva avere fino a 4 volte quello che avrebbe speso. Ora mancia piccola (0,01–0,1 gwei), tetto 1,5 × base fee, abbassato fino al saldo se il saldo copre comunque il costo; la finestra mostra il costo di adesso (gas, gwei, costo probabile e massimo, saldo del wallet, quanto manca) e una card troppo grande per una transazione (limite 16.777.216 gas) viene segnalata prima di firmare.

### Duello
- [ ] **Posizione, materiali e carte coperte nella board di partenza**: in Vs CPU e Test Duel i mostri messi sul campo nella board di partenza partivano sempre scoperti in Attacco, senza poter scegliere zona, posizione o materiali Xyz. Fatto: nel riepilogo di "Starting hand and board" ogni carta sul campo ha zona e posizione (scoperta in Attacco, scoperta in Difesa, coperta) e gli Xyz il pulsante Materials (scelti nel deck builder), come nello stato di partenza del Combo Trainer; un mostro Pendulum scoperto nella prima o nell'ultima zona Magie/Trappole è una scala.
- [ ] **Carte rivelate della mano avversaria**: le carte che rivelano o guardano la mano dell'avversario appaiono coperte e non vengono mostrate quando dovrebbero essere rivelate.
- [ ] **Carte avversarie orientate verso di lui**: le carte dell'avversario sul campo devono essere girate verso di lui, altrimenti si confondono.
- [ ] **Bottone Log e Chat inclinato su Windows**: ![alt text](image-2.png) su Windows il bottone che apre log e chat appare inclinato con "Tilted view in the Duel (like Master Duel) instead of from above"; dovrebbe stare sopra il campo, dritto.
- [ ] **Contorno di Deck ed Extra Deck vuoti**: ![alt text](image-3.png) completare il contorno del Deck e dell'Extra Deck quando l'avversario non ha Deck o Extra Deck, con "Tilted view in the Duel (like Master Duel) instead of from above" attiva.
- [ ] **Carte nel popup**: durante le partite le carte non appaiono nel popup a meno che non siano sul campo.
- [ ] **Carte in mano tra un Test Duel e l'altro**: il numero di carte in mano si azzera tra un Test Duel e il successivo.
- [ ] **Bottone del log coperto dalla carta**: ![alt text](image-4.png) alzare il bottone che apre il log, perché viene coperto dalla schermata della carta come in figura.
- [ ] **Livello modificato non visibile**: sul campo non si vede il livello di un mostro se è stato modificato da un effetto.
- [ ] **Replay persi dopo una dichiarazione di Tipo**: un duello in cui si dichiarava un Tipo ("Declare a Type") non finiva tra i replay, e il salvataggio fallito toglieva dalla lista anche i replay più vecchi (scambiato per memoria piena). Fatto: i replay salvano anche le risposte con numeri grandi (anche nei codici HELIOS-REPLAY), e solo la memoria piena toglie i replay più vecchi.

### Combo Trainer
- [ ] **Editor che torna in cima**: l'editor delle combo torna in cima alla combo ogni volta che si cancella un substep.
- [ ] **Auto mode istantanea**: se si abilita l'auto mode dopo aver modificato una combo a mano (in questo caso togliendo le zone selezionate), la combo avviene istantaneamente.
- [ ] **Special Summon doppio nell'Extra Deck**: ![alt text](image.png) la scritta Special Summon appare due volte nell'Extra Deck; causa non chiara (forse perché il mostro da evocare è un rank-up).
- [ ] **Quick effect sbagliato in auto mode**: quando un mostro ha due quick effect, in auto mode il Trainer può scegliere quello sbagliato; esempio Drastea sul campo nella seguente combo: HELIOS-COMBO:eyJ2IjozLCJuYW1lIjoidGVybWludXMgMSBDQyAyIGRpc2NhcmRzIiwiZmlyc3QiOnRydWUsImhhbmQiOlsyNTY2MTc0Myw0MjE0MTQ5Myw0MjE0MTQ5M10sInN0ZXBzIjpbeyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjoyNTY2MTc0MywiZGV0YWlscyI6W3sidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6InMiLCJzZXEiOjN9XX0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzgxNjUwNjk1XSwiZGVjayI6WzgxNjUwNjk1XX0seyJ0IjoieWVzbm8iLCJ5ZXMiOnRydWV9LHsidCI6ImNhcmRzIiwiY29kZXMiOls5NzU1NjMzNl0sImRlY2siOls5NzU1NjMzNl19XX0seyJraW5kIjoic3VtbW9uIiwiY29kZSI6OTc1NTYzMzYsImRldGFpbHMiOlt7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJtIiwic2VxIjozfV19LHsidCI6Inllc25vIiwieWVzIjp0cnVlLCJjb2RlIjo5NzU1NjMzNn0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzcwNDg4ODUxXSwiZGVjayI6WzcwNDg4ODUxXX0seyJ0Ijoib3B0aW9uIiwiZGVzYyI6IjU3MyJ9XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjo3MDQ4ODg1MSwiZGV0YWlscyI6W3sidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6InMiLCJzZXEiOjR9XX1dfSx7ImtpbmQiOiJhY3RpdmF0ZSIsImNvZGUiOjcwNDg4ODUxLCJkZXRhaWxzIjpbeyJ0Ijoib3B0aW9uIiwiZGVzYyI6IjczOTEyOTE3NDI2MTgwIn0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzgxNjUwNjk1XX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoibSIsInNlcSI6Mn1dfSx7InQiOiJwb3MiLCJwb3MiOjR9LHsidCI6Inllc25vIiwieWVzIjp0cnVlLCJjb2RlIjo3MDQ4ODg1MX0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzQzODcxMTY1XSwiZGVjayI6WzQzODcxMTY1XX1dfSx7ImtpbmQiOiJhY3RpdmF0ZSIsImNvZGUiOjgxNjUwNjk1LCJkZXRhaWxzIjpbeyJ0IjoiY2FyZHMiLCJjb2RlcyI6Wzk3NTU2MzM2XX0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzMxMDEwMDgxXX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoibSIsInNlcSI6M31dfSx7InQiOiJwb3MiLCJwb3MiOjF9LHsidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6InMiLCJzZXEiOjN9XX0seyJ0IjoieWVzbm8iLCJ5ZXMiOmZhbHNlLCJjb2RlIjozMTAxMDA4MX1dfSx7ImtpbmQiOiJzcHN1bW1vbiIsImNvZGUiOjY1ODQ4MTEzLCJkZXRhaWxzIjpbeyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzMxMDEwMDgxXX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoibSIsInNlcSI6M31dfSx7InQiOiJwb3MiLCJwb3MiOjF9LHsidCI6Inllc25vIiwieWVzIjp0cnVlLCJjb2RlIjo4MTY1MDY5NX0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzMyNDQyMDE3XSwiZGVjayI6WzMyNDQyMDE3XX1dfSx7ImtpbmQiOiJhY3RpdmF0ZSIsImNvZGUiOjY1ODQ4MTEzLCJkZXRhaWxzIjpbeyJ0IjoiY2FyZHMiLCJjb2RlcyI6Wzk3NTU2MzM2XX0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzM4MDA3NjQ5XSwiZGVjayI6WzM4MDA3NjQ5XX0seyJ0IjoieWVzbm8iLCJ5ZXMiOmZhbHNlfV19LHsia2luZCI6ImFjdGl2YXRlIiwiY29kZSI6MzI0NDIwMTcsImRldGFpbHMiOlt7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJzIiwic2VxIjozfV19XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjozMjQ0MjAxNywiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls2NTg0ODExM119LHsidCI6ImNhcmRzIiwiY29kZXMiOls1NDI2NTk4MF0sImRlY2siOls1NDI2NTk4MF19LHsidCI6Im9wdGlvbiIsImRlc2MiOiIzNDAxNzkyMDQxNzc5NSJ9LHsidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6Im0iLCJzZXEiOjJ9XX0seyJ0IjoicG9zIiwicG9zIjo0fV19LHsia2luZCI6ImFjdGl2YXRlIiwiY29kZSI6NjU4NDgxMTN9LHsia2luZCI6ImFjdGl2YXRlIiwiY29kZSI6NTQyNjU5ODAsImRldGFpbHMiOlt7InQiOiJjYXJkcyIsImNvZGVzIjpbODQwNTQ1NTZdLCJkZWNrIjpbODQwNTQ1NTZdfSx7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJzIiwic2VxIjoyfV19LHsidCI6ImNhcmRzIiwiY29kZXMiOlsyODg3NzM4Ml0sImRlY2siOlsyODg3NzM4Ml19LHsidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6Im0iLCJzZXEiOjN9XX0seyJ0IjoicG9zIiwicG9zIjoxfSx7InQiOiJ5ZXNubyIsInllcyI6dHJ1ZSwiY29kZSI6Mjg4NzczODJ9LHsidCI6ImNhcmRzIiwiY29kZXMiOls5MjQ3MjI3M10sImRlY2siOls5MjQ3MjI3M119XX0seyJraW5kIjoic3BzdW1tb24iLCJjb2RlIjo0ODI4NTc2OCwiZGV0YWlscyI6W3sidCI6InBpY2siLCJjb2RlIjo1NDI2NTk4MH0seyJ0IjoicGljayIsImNvZGUiOjI4ODc3MzgyfSx7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJtIiwic2VxIjoyfV19LHsidCI6InBvcyIsInBvcyI6MX1dfSx7ImtpbmQiOiJzcHN1bW1vbiIsImNvZGUiOjExMTMyNjc0LCJkZXRhaWxzIjpbeyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzQ4Mjg1NzY4XX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoibSIsInNlcSI6Mn1dfSx7InQiOiJwb3MiLCJwb3MiOjF9XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjoxMTEzMjY3NCwiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOlsxMDYwNDY0NF0sImRlY2siOlsxMDYwNDY0NF19XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjoxMDYwNDY0NCwiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls2NTg0ODExM119LHsidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6Im0iLCJzZXEiOjB9XX0seyJ0IjoicG9zIiwicG9zIjoxfSx7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJzIiwic2VxIjowfV19XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjo5MjQ3MjI3MywiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls2NTg0ODExM119LHsidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6Im0iLCJzZXEiOjF9XX0seyJ0IjoicG9zIiwicG9zIjoxfSx7InQiOiJ5ZXNubyIsInllcyI6dHJ1ZX0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzY4ODMxNjI1XSwiZGVjayI6WzY4ODMxNjI1XX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoicyIsInNlcSI6MH1dfV19LHsia2luZCI6ImFjdGl2YXRlIiwiY29kZSI6MzgwMDc2NDksImRldGFpbHMiOlt7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJzIiwic2VxIjo0fV19XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjo5MjQ3MjI3MywiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOlszODAwNzY0OV19LHsidCI6ImNhcmRzIiwiY29kZXMiOls4MDMyMDg3N10sImRlY2siOls4MDMyMDg3N119XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjo4MDMyMDg3NywiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls5MjQ3MjI3M119XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjozODAwNzY0OSwiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls4MDMyMDg3N119LHsidCI6Inllc25vIiwieWVzIjp0cnVlfSx7InQiOiJjYXJkcyIsImNvZGVzIjpbNDM4NzExNjVdfSx7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJtIiwic2VxIjozfV19LHsidCI6InBvcyIsInBvcyI6NH0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzQzODcxMTY1XSwiZGVjayI6WzQzODcxMTY1XX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoicyIsInNlcSI6MX1dfV19LHsia2luZCI6ImFjdGl2YXRlIiwiY29kZSI6ODQwNTQ1NTYsImRldGFpbHMiOlt7InQiOiJjYXJkcyIsImNvZGVzIjpbOTI0NzIyNzNdfV19LHsia2luZCI6InNwc3VtbW9uIiwiY29kZSI6NjgyMzEyODcsImRldGFpbHMiOlt7InQiOiJjYXJkcyIsImNvZGVzIjpbOTI0NzIyNzNdfSx7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJtIiwic2VxIjoxfV19LHsidCI6InBvcyIsInBvcyI6MX1dfSx7ImtpbmQiOiJhY3RpdmF0ZSIsImNvZGUiOjQzODcxMTY1fSx7ImtpbmQiOiJhY3RpdmF0ZSIsImNvZGUiOjY4MjMxMjg3LCJkZXRhaWxzIjpbeyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzY4ODMxNjI1LDg0MDU0NTU2XX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoicyIsInNlcSI6MH1dfSx7InQiOiJ6b25lIiwicGxhY2VzIjpbeyJtaW5lIjp0cnVlLCJsb2MiOiJzIiwic2VxIjoxfV19LHsidCI6ImNhcmRzIiwiY29kZXMiOls1MTY2OTg0N10sImRlY2siOls1MTY2OTg0N119XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjo1MTY2OTg0N30seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjo1MTY2OTg0NywiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls2ODIzMTI4N119LHsidCI6ImNhcmRzIiwiY29kZXMiOls0MjE0MTQ5M119LHsidCI6ImNhcmRzIiwiY29kZXMiOls0Mzg3MTE2NV0sImRlY2siOls0Mzg3MTE2NV19LHsidCI6Im9wdGlvbiIsImRlc2MiOiI1NDE3OTc2MTQ4Nzg3NCJ9LHsidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6Im0iLCJzZXEiOjR9XX0seyJ0IjoicG9zIiwicG9zIjo0fV19LHsia2luZCI6InNwc3VtbW9uIiwiY29kZSI6NTY5MTAxNjcsImRldGFpbHMiOlt7InQiOiJwaWNrIiwiY29kZSI6NDM4NzExNjV9LHsidCI6InBpY2siLCJjb2RlIjo0Mzg3MTE2NX0seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoibSIsInNlcSI6NH1dfSx7InQiOiJwb3MiLCJwb3MiOjF9XX0seyJraW5kIjoic3BzdW1tb24iLCJjb2RlIjo5MjM1OTQwOSwiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls1NjkxMDE2N119LHsidCI6InBpY2siLCJjb2RlIjo0MjE0MTQ5M30seyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoibSIsInNlcSI6NH1dfSx7InQiOiJwb3MiLCJwb3MiOjF9XX0seyJraW5kIjoiYWN0aXZhdGUiLCJjb2RlIjo2ODIzMTI4NywiZGV0YWlscyI6W3sidCI6ImNhcmRzIiwiY29kZXMiOls5MjQ3MjI3M119LHsidCI6ImNhcmRzIiwiY29kZXMiOls5MjQ3MjI3M119LHsidCI6InpvbmUiLCJwbGFjZXMiOlt7Im1pbmUiOnRydWUsImxvYyI6Im0iLCJzZXEiOjN9XX0seyJ0IjoicG9zIiwicG9zIjoxfSx7InQiOiJ5ZXNubyIsInllcyI6ZmFsc2V9LHsidCI6Inllc25vIiwieWVzIjp0cnVlLCJjb2RlIjoxMTEzMjY3NH0seyJ0IjoiY2FyZHMiLCJjb2RlcyI6WzY4ODMxNjI1XX0seyJ0Ijoib3B0aW9uIiwiZGVzYyI6IjExNjczNDU0NzcyMjI4In1dfSx7ImtpbmQiOiJhY3RpdmF0ZSIsImNvZGUiOjY4ODMxNjI1LCJkZXRhaWxzIjpbeyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoicyIsInNlcSI6Mn1dfSx7InQiOiJjYXJkcyIsImNvZGVzIjpbOTI0NzIyNzNdfV19LHsia2luZCI6InNldCIsImNvZGUiOjgwMzIwODc3LCJkZXRhaWxzIjpbeyJ0Ijoiem9uZSIsInBsYWNlcyI6W3sibWluZSI6dHJ1ZSwibG9jIjoicyIsInNlcSI6NH1dfV19XSwiaW50ZXJydXB0cyI6W10sInRhZ3MiOltdLCJjYXJkcyI6eyJtYWluIjpbNzA0ODg4NTEsNDM4NzExNjUsNDM4NzExNjUsNDM4NzExNjUsOTI0NzIyNzMsOTI0NzIyNzMsOTI0NzIyNzMsMTA2MDQ2NDQsMzM4NTQ2MjQsMjg4NzczODIsMjg4NzczODIsMjg4NzczODIsNTQyNjU5ODAsNTQyNjU5ODAsNTQyNjU5ODAsNDIxNDE0OTMsNDIxNDE0OTMsNDIxNDE0OTMsODQxOTI1ODAsODQxOTI1ODAsODQxOTI1ODAsMTQ1NTgxMjcsMTQ1NTgxMjcsMTQ1NTgxMjcsOTQxNDUwMjEsODE2NTA2OTUsMzgwMDc2NDksMzgwMDc2NDksMzgwMDc2NDksODQwNTQ1NTYsNjg4MzE2MjUsMzI0NDIwMTcsMzI0NDIwMTcsMzI0NDIwMTcsNTE2Njk4NDcsMjU2NjE3NDMsNDgxMzAzOTcsNDgxMzAzOTcsNDgxMzAzOTcsODAzMjA4NzcsOTc1NTYzMzYsOTc1NTYzMzYsOTc1NTYzMzZdLCJleHRyYSI6WzEzMjQzMTI0LDExNzY1ODMyLDU0NzU3NzU4LDY4MjMxMjg3LDY4MjMxMjg3LDU2OTEwMTY3LDkyMzU5NDA5LDk1NjI2MzgyLDk1NjI2MzgyLDExMTMyNjc0LDY1ODQ4MTEzLDY1ODQ4MTEzLDMxMDEwMDgxLDMxMDEwMDgxLDQ4Mjg1NzY4XSwic2lkZSI6WzI3MjA0MzExLDI3MjA0MzExLDI3MjA0MzExLDczNjQyMjk2LDczNjQyMjk2LDE4MTQ0NTA3LDE0NTMyMTYzLDE0NTMyMTYzLDE0NTMyMTYzLDQxNDIwMDI3LDQwNjA1MTQ3LDQwNjA1MTQ3LDg0NzQ5ODI0LDg0NzQ5ODI0LDg0NzQ5ODI0XX19
- [ ] **Finestra aperta a fine auto player**: a volte l'auto player del Trainer finisce con una finestra aperta.
- [ ] **Numero dello step non centrato**: ![alt text](image-1.png) il numero dello step non è centrato e appare mezzo coperto.

### HDPC
- [ ] **Extra Deck in più copie**: aggiungendo una carta a una categoria si apre il deck builder, che mostra ogni carta del deck in una sola copia (giusto), ma le carte dell'Extra Deck appaiono in più copie anche se non dovrebbero.
- [ ] **Descrizione tagliata**: la descrizione della HDPC viene tagliata prima della fine.
- [ ] **Carta in più categorie**: una carta può stare solo in una categoria alla volta, ed è sbagliato.

### Card Tools
- [ ] **How to get any card: tipo di evocazione**: un'evocazione Fusion/Synchro/Xyz/Link/Rituale contava per qualunque mostro (es. Ketu Dracotail, "Fusion Summon", tra i modi di prendere Stardust Dragon). Ora vale solo per i mostri di quel tipo che si possono evocare così; una Special Summon semplice non conta per i mostri che "Must be Synchro Summoned" (o simili), a meno che l'effetto la tratti come quell'evocazione o ignori le condizioni di evocazione.
- [ ] **Deck Restrictions: restrizioni non trovate**: mancavano "you cannot Normal or Special Summon" (Super Starslayer TY-PHON), "You cannot Pendulum Summon, except …" (Couplet), "cards cannot be added from either player's Main Deck" (Droll & Lock Bird), "your monsters cannot attack directly" (S:P Little Knight), "neither player can …" e "You cannot activate non-LIGHT monster effects" (Shopina), più attacchi, Fusion/Synchro/Xyz/Link/Ritual Summon, "you can only Special Summon Level 3 or higher", effetti nel GY, Set. Le frasi "you cannot" che non si sanno leggere restano come "To check on the card" invece di sparire.

### Deck builder
- [ ] **Schermate del deck senza deck builder**: ![alt text](image-5.png) alcune schermate che lavorano sul deck non usano il deck builder.
- [ ] **Carte TCG segnate come OCG**: carte uscite sia in TCG sia in OCG (es. W:P Fancy Ball, Unchained Oni of Shyma) avevano il badge OCG e il nome tradotto dall'OCG, perché il database di ProjectIgnis non le ha ancora aggiornate. Ora, se per YGOPRODeck sono già uscite in TCG, diventano TCG+OCG con nome e testo ufficiali; i dati si rigenerano ogni giorno (1.0.56).
- [ ] **Token di Helios nella ricerca**: le carte personalizzate con "Token look" comparivano cercando "token"; ora, come i Token veri, non compaiono nella ricerca e non entrano nel Deck, ma restano tra le carte collegate (1.0.44).

### Interfaccia
- [ ] **Sito deployato bloccato su schermo vuoto**: dopo il deploy programmato del 13/12 la CDN di GitHub Pages serviva vuote le versioni compresse (gzip) di alcuni file JS/CSS e ygoweb.eu restava sullo sfondo (lo standalone invece andava); ripubblicare non bastava, perché i file avevano lo stesso nome. Ora ogni build mette i file in una cartella sua (assets/<id>/), così ogni deploy ha indirizzi nuovi (1.0.77).
- [ ] **Registrazione dello username ripresa sul contratto sbagliato**: dopo un nuovo deploy del registro, Helios riprendeva il primo passo (commit) fatto sul registro vecchio e il secondo passo falliva; ora una registrazione a metà vale solo per il suo registro e la sua rete.
- [ ] **Player card fuori dal riquadro in Settings**: testi, pulsanti, motivi e mazzi della Player card uscivano dalla colonna di Settings e venivano tagliati; ora la colonna si adatta e motivi e mazzi vanno a capo.
- [ ] **Scheda svuotata da un altro browser**: aprendo Helios in un secondo browser con lo stesso profilo (es. Chrome oltre a Zen), la scheda pubblica veniva ripubblicata senza immagine, frase, colori e mazzi, che stanno solo nel browser dove si sono scelti. Ora all'avvio i dati mancanti si prendono dalla scheda pubblicata, e se questa è diversa da quella del browser (es. già svuotata) viene ripubblicata completa.
- [ ] **Esc chiudeva anche le finestre sotto**: con due finestre aperte (o il deck builder aperto sopra una finestra) Esc le chiudeva tutte; ora chiude solo quella in cima.
- [ ] **Spazio vuoto e colonne sbilanciate in Settings**: una scheda alta lasciava spazio vuoto sotto le vicine e le schede finivano quasi tutte in una colonna; ora ognuna va nella colonna più corta.
- [ ] **Colore della deck box non applicato**: il colore scelto non arrivava alla scatola (le variabili CSS nello style venivano ignorate).

### Draft
- [ ] **Draft bloccato dopo l'ultima pick**: il draft si ferma del tutto dopo l'ultima pick (trovato contro i bot; uscendo il draft appare ma non si riesce a rientrare). Non riprodotto né in locale né online: ora l'errore compare a schermo, il draft viene salvato e "Rejoin" apre il draft finito. Testare e mandare il messaggio d'errore se ricapita.
- [ ] **Contorno della copertina del bundle**: ![alt text](image-6.png) quando si sceglie la copertina di un bundle il contorno è in parte offuscato.
- [ ] **Tasto destro nel draft**: durante il draft il tasto destro offriva di uscire dalla pagina invece di aprire la carta cliccata in dettaglio; dopo la correzione scambiare la funzione dei due tasti per un'esperienza più coerente.
- [ ] **More filters non scorre**: ![alt text](image-7.png) il pannello More filters non si può scorrere e appare tagliato di netto.
- [ ] **Drag and drop delle rarità**: nel draft editor il drag and drop delle rarità delle carte singole smette di funzionare per rarità con molte carte (sulla cinquantina).

---

## 3. Corretti e verificati

### Combo Trainer
- [x] **Carta tagliata in Record a combo**: nella schermata "Record a combo" la carta più a sinistra tra quelle selezionate entrava nel bordo sinistro della finestra.
- [x] **Starting hand sovrapposta in Edit combo**: nella schermata "Edit combo" le combo con troppi step occupavano molto spazio e la finestra della starting hand finiva sopra la decklist, nascondendo le carte.
- [x] **Strict mode e evocazione Pendulum**: la strict mode chiedeva di evocare un mostro specialmente ma non riconosceva che andava fatto con un'evocazione Pendulum.
- [x] **Finestra minimizzata che riappare**: uscendo da una partita in strict mode con una finestra aperta ma minimizzata, la finestra continuava a riapparire sia fuori dalla partita sia iniziandone una nuova.
- [x] **Più precise choice in strict mode**: se una carta aveva più di una "precise choice", la strict mode non costringeva a seguire le istruzioni dopo la prima.
- [x] **Select cards bloccato tornando indietro**: un'attivazione con una "precise choice" di tipo "select cards" non accettava più input se si sceglieva la cosa giusta, si tornava indietro e si provava a riselezionarla.
- [x] **Opzioni degli step solo registrando**: alcune opzioni degli step comparivano registrando una combo ma non nell'editor.
- [x] **Scelta delle carte uniforme nell'editor**: nell'editor c'erano troppi modi diversi di scegliere le carte (finestra del database per "add card" di una "precise choice", menu a tendina per i mostri negli "steps"). Ora c'è ovunque la grafica del database, limitata alle carte della decklist tranne che in "hand trap" e "starting board state", dove si può scegliere qualsiasi carta.

### Duello
- [x] **Mostri normali in mano**: i mostri normali non venivano mostrati correttamente in mano durante le partite.

### Interfaccia
- [x] **Scheda del giocatore non centrata**: la pagina del link della scheda (#p/…), a finestra grande o a schermo intero, mostrava la scheda attaccata a sinistra; ora è al centro.
