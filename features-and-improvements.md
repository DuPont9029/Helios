# Features and Improvements

`*` = funzione grande o difficile/impossibile da implementare: si fa solo se richiesta esplicitamente.

Tre sezioni:
1. **Da implementare**: quello che manca.
2. **Implementate, da testare**: fatte, da provare da noi. Claude può spostare qui una voce quando la implementa.
3. **Implementate e verificate**: provate da noi. Solo noi spostiamo qui una voce, Claude mai.

---

## 1. Da implementare

- [ ] * **Motore ibrido TCG/OCG**: il motore ibrido TCG/OCG di Omega compilato in WebAssembly.
- [ ] * **Carte anime e Rush**: modalità con carte anime e Rush come in YGO Omega (serve una nuova fonte per le immagini).

### Carte e dati
- [ ] * **Importare collezioni**: importare la collezione da altri simulatori.
- [ ] * **ai custom card editor**: per come è implementato il custom card editor gli si da un prompt e fa tutta la carta e il codice in base a quello. io voglio che fa il codice in base alla carta per come è stata customizzata e in base al testo. quindi data la carta deve outputtare lo script lua che la fa funzionare in game
### Contenuti per iniziare
- [ ] * **Combo delle decklist base**: combo per le decklist base.

### Interfaccia
- [ ] * **Overhaul del menu**: rifare il menu principale. 
---

## 2. Implementate, da testare

### Interfaccia
- [ ] **Profilo nella home**: in alto a destra nella home username (con il segno di verificato se registrato on-chain) e tag OG, sotto titolo, rating ELO e amici online (cliccando si apre la scheda Friends). Accanto la foto profilo con un anello nel colore del titolo, pieno quanto manca al titolo successivo (i punti mancanti al passaggio del mouse); cliccando sulla foto si apre la propria player card. Il bottone Friends separato non c'è più.
- [ ] **Mazzi della card dalle deck box**: in Settings → Player card i mazzi della card si scelgono dalla schermata delle deck box (come Deck), con i mazzi salvati e quelli giocati online: un clic sulla scatola la sceglie o la toglie (massimo 3, numerate nell'ordine di scelta), l'occhio apre la lista in sola lettura.
- [ ] **copiare liste di amici**: aggiungere un bottone quando si visualizza una delle tre decklist mostrate sulla scheda del profilo di un giocatore che permette di copiarle nella propria collezione Fatto: "Copy to my decks" nel deck viewer aperto dalla scheda di un giocatore.

### Duello
- [ ] **Foto profilo nei duelli online**: nei duelli tra giocatori ognuno vede la foto dell'altro accanto al nome (e la propria). La foto viaggia nel messaggio iniziale della partita P2P, quindi si vede anche se la scheda dell'avversario non è pubblicata o i relay non rispondono; prima arrivava solo dai relay.
- [ ] **Mano e board di partenza in Vs CPU e Test Duel**: nel setup "Starting hand and board" apre il deck builder con mano, campo, GY e carte bandite di entrambi i giocatori. Le carte della mano sono sempre in mano (il resto si pesca normalmente), quelle in gioco si tolgono dal mazzo se ci sono, altrimenti si aggiungono; mostri scoperti in Attacco, Magie Terreno scoperte, altre Magie/Trappole coperte. Le carte bandite si girano una per una con l'occhio nel riepilogo (scoperte o coperte). L'ultima scelta resta salvata, "Clear" torna alla partenza normale.
- [ ] **Costi di scarto dalla mano**: per i costi che scartano non si apre una finestra, si sceglie direttamente dalla mano.
- [ ] **Spessore di Deck ed Extra Deck**: mostrare lo spessore del Deck e dell'Extra Deck nella vista inclinata ("Tilted view in the Duel (like Master Duel) instead of from above").

### Trainer
- [ ] **Salta alla endboard**: nel pannello del Trainer "Skip to end board" gioca il resto della combo da solo e senza animazioni, fino alla board finale.
- [ ] **Controlli in auto mode**: bloccati in auto mode nel Trainer si può comunque cambiare la velocità delle animazioni e usare il bottone del fullscreen.

### Deck builder
- [ ] **Filtro avanzato**: filtro ispirato a https://www.db.yugioh-card.com/yugiohdb/card_search.action?ope=1 (senza data di uscita, che non abbiamo), con il filtro per stato nella banlist.
- [ ] **Opzioni secondo la situazione**: in qualunque modo si apra, il deck builder mostra le opzioni utili in quel momento (es. sorting).
- [ ] **Esporta come immagine**: esportare un deck come immagine.
- [ ] **No deck**: tra i deck c'è "No deck", da usare come calcolatore ipergeometrico (tipo https://stattrek.com/online-calculator/hypergeometric).
- [ ] **Copertina a scelta**: la copertina di bundle e deck si sceglie tra le carte che contengono; senza scelta è la prima.
- [ ] **Deck box vera**: la scatola del mazzo è un parallelepipedo con cima e fianco allineati agli spigoli del fronte e la linea del coperchio.
- [ ] **Colore e copertina della deck box**: pulsante con la tavolozza su ogni mazzo dell'elenco (e Deck → Deck box nell'editor) per scegliere la carta di copertina e il colore (11 proposti, automatico o libero).
- [ ] **Colori dei Base decks**: Radiant Typhoon indaco, Labrynth cremisi, Centur-ion bianco, Melorbious viola, Blue-Eyes oro (anche le copie già salvate).

### Card Tools
- [ ] **Card Tools nascosti**: CARD_TOOLS = false in src/data/features.js toglie dall'interfaccia la voce di Training, "Restrictions…" nel deck builder e il proxy del meta in Settings; il codice resta e con true torna tutto.
- [ ] **How to get any card**: Training → Card Tools → Get any card. Scelta una carta, le carte che la aggiungono alla mano, la Evocano, la mandano al GY o la posizionano prendendola dal Deck o dall'Extra Deck, lette dal testo inglese (src/data/card-text.js), divise in: per nome o archetipo, per statistiche, condizionali, generiche. Filtri per azione, citazione dell'effetto, "See as a decklist" nel deck builder, filtro facoltativo sulle carte di un mazzo. Le carte Forbidden nella banlist del formato (Settings → Card Tools) non compaiono.
- [ ] **Super Polymerization**: Card Tools → Super Poly. Contro i mazzi scelti (di default i 10 più giocati del meta della settimana) i mostri Fusion con Materiali generici, letti solo dal testo, che si Evocano coi loro mostri: matrice mostro Fusion × mazzo, clic su una cella per vedere i Materiali nel mazzo. Per ogni mazzo si scelgono i mostri da prendere (deck picker con l'Extra Deck); opzione "Also count my own monsters".
- [ ] **Deck Restrictions**: le restrizioni del mazzo ("you cannot Special Summon, except …", Extra Deck, Normal Summon, attivazioni, ricerche, Battle Phase), con durata, carte del mazzo bloccate e percentuale; prima quelle che durano tutto il Duel. Anche nel deck builder: Deck ▾ → Restrictions….
- [ ] **Which hand trap / Which Dominus**: per 16 hand trap la probabilità di trovare un bersaglio nella mano iniziale di ogni mazzo (5 o 6 carte), +N carte dell'Extra Deck, le più generiche e i mazzi più esposti; clic su una cella per vedere i bersagli. Scheda Which Dominus: per i 4 Dominus i mostri del proprio mazzo bloccati, la probabilità di averne uno in mano con la Dominus, le coppie.
- [ ] **How to get any card: evocazione col mazzo**: con "Only the cards of a deck" e un mostro dell'Extra Deck, un riquadro in alto dice se il mazzo lo può evocare normalmente (Synchro, Xyz, Link, Fusion con Polymerization o simili nel mazzo) e con quali Materiali, letti dal testo; se no, il motivo.
- [ ] **Deck Restrictions: dettagli e vista d'insieme**: per ogni restrizione il tipo (Summon, Effect activation, Search, Battle lock), "Both players", "Heavy on this deck" / "Hits part of the deck" con le copie coinvolte, l'elenco delle carte bloccate con immagine e copie, la probabilità di avere in mano una carta bloccata insieme a quella che impone la restrizione (primi e secondi). "All the deck" apre la decklist nel deck builder con sotto ogni carta "Imposes · …" / "Locked · …" e i tipi che evidenziano le carte.
- [ ] **Restrizioni precalcolate**: il parser riconosce molte più forme (circa 1.200 carte) e scripts/build-restrictions.mjs (npm run restrictions, anche dentro npm run data e nello standalone) le salva in data/restrictions.json; le carte personalizzate e un file di un'altra versione del parser si leggono nel browser.
- [ ] **Meta della settimana**: i mazzi da yugiohmeta.com (TCG e OCG, i 20 più giocati) scaricati dalla GitHub Action in data/meta.json (npm run meta); "Reload" li riscarica dal browser attraverso un proxy CORS impostabile in Settings → Card Tools (con chiave privata, header X-API-Key).

### Cube editor
- [ ] **Bundle e carte più grandi**: bundle e carte più grossi sullo schermo.
- [ ] **Immagini tenute in memoria**: le immagini delle carte non si ricaricano di continuo, restano caricate per la sessione.
- [ ] **Rarità con + e −**: nella schermata di modifica di un bundle la rarità si cambia anche con i bottoni + e −.
- [ ] **"+" in fondo a ogni rarità**: un bottone "+" (come New bundle) alla fine di ogni lista di bundle crea un bundle nuovo già di quella rarità.
- [ ] **Copie uguali raggruppate**: nel deck editor del cube le carte uguali sono raggruppate come nell'HDPC, così due copie della stessa carta non possono avere rarità diverse.
- [ ] **Sorter per rarità**: nell'editor delle carte singole di un cube, ordinamento delle carte dentro le loro rarità.
- [ ] **Versioni e fork**: aggiornare o forkare un cube a una nuova versione, con la lista dei cambiamenti tra le due.
- [ ] **Statistiche del cube**: per ogni versione giocata online, pick media di carte e bundle, win-rate delle carte messe nel deck (non solo in collezione) e, da questi dati, la classifica dei bundle e delle carte più forti.

### Draft
- [ ] **Nomi dei bundle che scorrono**: durante il draft il nome di un bundle scorre quando ci passa sopra il cursore.
- [ ] **Tab laterale minimizzabile**: overhaul della tab laterale durante il draft; si può minimizzare e si riapre quando ci si trascina sopra un item per sceglierlo.
- [ ] **Preset per provare i deck draft**: preset nelle rules senza limiti di deckbuilding; Main ed Extra Deck sullo stesso schermo e il Side nell'altra tab. Il deck viene tracciato durante il draft e si apre nel deck editor a fine draft; ogni pick va in Main o Side a seconda della tab aperta quando è stato scelto.
- [ ] **Vista per bundle**: vista per bundle nel deck editor del draft.
- [ ] **Artwork alternativi**: nel deck editor del draft si possono usare gli altri artwork di una carta che hai in collezione (attenzione alle carte con lo stesso nome che non sono la stessa carta, come Fallen of the White Dragon).
- [ ] **Altri formati di draft**: oltre all'Helios Bundle Draft si possono creare e giocare contro i bot Cube Draft (round di pacchetti passati a sinistra e a destra), Sealed (si aprono i pacchetti e si costruisce il mazzo), Rochester Draft (un pacchetto alla volta scoperto, a serpentina), Winston Draft e Grid Draft (in due, contro un bot) e Rotisserie Draft (tutto il pool scoperto, a serpentina). Le modalità nuove usano un solo pool di carte singole, ogni carta esce una volta sola; nella scheda Settings del formato si scelgono i numeri (round, carte per pacchetto, pacchetti, pile, griglie, scelte) e i limiti del mazzo. Online per ora solo l'Helios Bundle Draft.

### Replay e spettatori
- [ ] **Aggiungere funzionalità di replay**: la funzionalità di replay per partite fatte sia online che contro amici va aggiunta in primo luogo consentendo di vedere ed esportare sia come video che come codice replay di helios
- [ ] **qualità dei video dei replay**: il video esportato è di qualità infima migliorala considerevolmente
- [ ] **configurazione schermo**: cosa appare alla sininstra dei replay deve essere configurabile; o nulla o il log o (se nel trainer) il combo log. Inoltre non dovrebbero apparire le icone dei bottoni che sono utili durante una partita ma non senvono a chi guarda, tipo il toggle della chain, le impostazionie l'opzione di autoselezione delle zone
- [ ] **life points coperti nel replay**: adesso la finestra del log copre i life points del giocatore 1, spostare i life points a destra dove adesso si trova il pulsante delle impostazione, dell'autoplace e del toggle.

### Carte e dati
- [ ] **Testo di vittoria delle carte personalizzate**: nell'editor delle carte personalizzate il campo "Victory text". Lo script chiama Duel.Hint(HINT_CARD,0,id) e Duel.Win(tp,0x60) (un codice da 0x60 a 0xff); a fine duello si legge il testo della carta che ha fatto vincere (o "Victory by the effect of "Nome"" se il campo è vuoto e il codice non è ufficiale), non quello del codice: lo stesso codice nelle carte dell'avversario non crea conflitti. Il testo va all'avversario con la carta.
- [ ]  **Editor di carte custom**: editor in gioco con editor di script integrato; le carte devono essere usabili online e visibili all'avversario.
- [ ]  **Popolarità da YGOPRODeck**: integrare il database di www.ygoprodeck.com per filtrare per popolarità, utile in più parti del client.
- [ ]  **Related cards**: carte collegate come in Master Duel.
- [ ] **share deck**: possibilità di sharare una decklist a un amico (e se è offline gli appare un popup quando si riconnette) o tramite un link Fatto: Deck builder → Export → "Share (friend or link)…": link `#d/…` da copiare (si apre nel deck viewer con "Save to my decks") e amici a cui mandarlo; se l'amico è offline la finestra gli compare alla riconnessione (entro 2 giorni, finestra dei relay).
- [ ] **deck banlist**: quando cambio la banlist in un deck e chiudo il deck se ne apro un altro rimane sulla banlist che avevo cambiato. fai che si ricorda le banlist con cui ho lavorato on a deck basis Fatto: ogni mazzo ricorda la sua banlist; un mazzo senza banlist scelta parte da quella predefinita.
- [ ] **browsing di carte nel custom card editor**: permettere accesso al database di carte nel card editor per vedere i dati di carte e permettere di copiare snippets di testo dalle suddette,  voglio anche poter duplicare una carta nel database Fatto: bottone "Database" nell'editor delle carte custom (deck builder con la ricerca, dati e testo nel pannello a sinistra con "Copy text"); le carte messe nella parte vengono duplicate come carte custom (dati, testo, script e artwork se scaricabile).
- [ ] **archetype custom nel card editor**: permettere di creare archetype. di default la carta non è aggiunta a nessun archetype.  La UI dà la scelta tra: creare un nuovo archetype o utilizzarne uno esistente se si sceglie la seconda opzione apre il dropdown gia nell'app ![alt text](image.png) Fatto: Archetype con None (predefinito) / Existing (il menu degli archetipi, anche quelli custom) / New (nome → setcode libero, mostrato per gli script); l'archetipo viaggia con la carta.
- [ ] **note in custom card editor**: mettere un paragrafo (in markdown github) dove posso aggiungere note (che non appaiono in alcun modo sulla carta) per ricordarmi dettagli di creazione o implementazione Fatto: campo Notes con Write/Preview (Markdown stile GitHub); non va sulla carta né all'avversario.

### Online e formati
- [ ]  **Banlist custom**: supporto alle banlist personalizzate (da aggiungere insieme al drafting).
- [ ] **VG9ybmVpIGEgcHJlbWksIGZhc2UgMSAoYnJhbmNoIGRhcmtuZXNzLW9mLWVuaWdtYSk=**: b3B6aW9uZSBuYXNjb3N0YSwgc2kgc2Jsb2NjYSBzY3JpdmVuZG8gbGEgcGFyb2xhIGluIHVuYSBjYXNlbGxhIGRlbGxlIGltcG9zdGF6aW9uaSwgaW4gcXVhbHVucXVlIGZvcm1hIChtYWl1c2NvbGUgbyBtaW51c2NvbGUsIGNvbiBvIHNlbnphIHNwYXppLCB0cmF0dGluaSwgdHJhdHRpbmkgYmFzc2kgbyBwdW50aTsgbm9uIG5lbCBub21lIG7DqSBuZWxsbyB1c2VybmFtZTsgbGEgcGFyb2xhIHNpIHRvZ2xpZSBkYWxsYSBjYXNlbGxhKS4gU2VuemEgc2Jsb2NjbyB1biB0b3JuZW8gYSBwcmVtaSBub24gc2kgdmVkZSBuZW1tZW5vIGNvbiBpbCBjb2RpY2UgKCJUaGlzIHRvdXJuYW1lbnQgaXMgbm90IGF2YWlsYWJsZSIpOiBzZXJ2ZSBwZXIgY3JlYXJsbywgYXJiaXRyYXJsbyBlIGdpb2NhcmxvLiBTZXppb25lICJQcml6ZSB0b3VybmFtZW50cyIgbmVsbGUgaW1wb3N0YXppb25pOiBkaXNwb25pYmlsZSBjb21lIGFyYml0cm8sIHB1bnRlZ2dpbyBkYSBhcmJpdHJvLCBub2RvIE1vbmVybywgbmFzY29uZGkgZGkgbnVvdm8uIE5lbGxhIGNyZWF6aW9uZSBkZWwgdG9ybmVvOiBwcmVtaW8gZmFjb2x0YXRpdm8gKHF1b3RhIGluIFhNUiwgZGl2aXNpb25lLCBmZWUgZGVnbGkgYXJiaXRyaSwgcHVudGVnZ2lvIG1pbmltbyk7IHNvcnRlZ2dpbyBjYXN1YWxlIHRyYSBnbGkgYXJiaXRyaSBjb2xsZWdhdGkgY29uIGlsIHB1bnRlZ2dpbyBtaW5pbW8sIGludml0byBjb24gYXZ2aXNvIGRpIG5vbiBkaXNjb25uZXR0ZXJzaSwgY2hpIHJpZml1dGEgdmllbmUgc29zdGl0dWl0bzsgZGEgMyBhIDUgYXJiaXRyaSAoMiBmaXJtZSBjb24gMyBhcmJpdHJpLCAzIGNvbiBkaSBwacO5KTogc2kgY2VyY2FubyA1IHNlIGNlIG5lIHNvbm8gYWJiYXN0YW56YSwgc2kgcGFydGUgYW5jaGUgc2UgbmUgYWNjZXR0YW5vIHNvbG8gMzsgY2hpIGNoaXVkZSBIZWxpb3Mgcml0aXJhIGlsIHN1byBhbm51bmNpby4gU29sbyBjb24gdW5vIHVzZXJuYW1lIHZlcmlmaWNhdG8gKGNvbnRybyBnbGkgYWNjb3VudCBmYWxzaSk6IG9yZ2FuaXp6YXRvcmUsIGdpb2NhdG9yaSAobCdvcmdhbml6emF0b3JlIGFsbCdhdnZpbyBlc2NsdWRlIGNoaSBub24gY2UgbCdoYSkgZSBhcmJpdHJpOyBsZSByZWNlbnNpb25pIGRlZ2xpIGFyYml0cmkgY29udGFubyBzb2xvIGRhIGNoaSBoYSBsbyB1c2VybmFtZTsgaSB0b3JuZWkgVENHIG5vcm1hbGkgcmVzdGFubyBhcGVydGkgYSB0dXR0aS4gUmlxdWFkcm8gZGVsIG1vbnRlcHJlbWkgbmVsIHRvcm5lbzsgZ2xpIGFyYml0cmkgc2VnbmFsYW5vIGRpIGVzc2VyZSBjb2xsZWdhdGkgZSBhIGZpbmUgdG9ybmVvIGkgZ2lvY2F0b3JpIG5lIHNjcml2b25vIGxlIHJlY2Vuc2lvbmkgKHB1bnRlZ2dpbykuIERlcG9zaXRpLCBwYWdhbWVudGkgZSBkdWVsbGkgYXJiaXRyYXRpIG5lbGxlIGZhc2kgMiBlIDMu
- [ ] **VG9ybmVpIGEgcHJlbWksIGZhc2UgMjogZGVwb3NpdGkgbXVsdGlmaXJtYSAoYnJhbmNoIGRhcmtuZXNzLW9mLWVuaWdtYSk=**: b2duaSBxdW90YSBzdGEgaW4gdW4gc3VvIHBvcnRhZm9nbGlvIE1vbmVybyBtdWx0aWZpcm1hIHRyYSBpbCBnaW9jYXRvcmUgZSBnbGkgYXJiaXRyaSAoMiBmaXJtZSBjb24gMyBhcmJpdHJpLCAzIGNvbiA0IG8gNSksIGNyZWF0byBjb24gbWVzc2FnZ2kgY2lmcmF0aSBzdWkgcmVsYXkuIEFsbCdpc2NyaXppb25lIHNpIHNjZWdsaWUgbCdpbmRpcml6em8gcGVyIHByZW1pIGUgcmltYm9yc2kgKHByb3Bvc3RvIHF1ZWxsbyBkZWxsZSBwYXJvbGUgZGVsIHByb2ZpbG8sIG8gcXVlbGxvIGRlbGxlIGltcG9zdGF6aW9uaSk7IHBvaSBIZWxpb3MgbW9zdHJhIGwnaW5kaXJpenpvIGRlbCBkZXBvc2l0byBlIGxhIHF1b3RhIGRhIG1hbmRhcmUgZGEgcXVhbHNpYXNpIHBvcnRhZm9nbGlvIE1vbmVyby4gSWwgZGVwb3NpdG8gdmFsZSBkb3BvIDEgY29uZmVybWEsIHF1YW5kbyBsbyBzZWduYWxhbm8gYWJiYXN0YW56YSBhcmJpdHJpOyBhbGwnaW5pemlvIGwnb3JnYW5penphdG9yZSBlc2NsdWRlIGNoaSBub24gaGEgbGEgcXVvdGEgY29uZmVybWF0YS4gQXBwZW5hIGxlIG1vbmV0ZSBzb25vIHNwZW5kaWJpbGkgKDEwIGJsb2NjaGkpIGdsaSBhcmJpdHJpIGZpcm1hbm8gdW4gcmltYm9yc28gY2hlIHRpZW5lIGwnb3JnYW5penphdG9yZTogc2VydmUgc29sbyBsYSBmaXJtYSBkZWwgZ2lvY2F0b3JlLCBlIGxvIHJpY2V2ZSBzZSBpbCB0b3JuZW8gdmllbmUgYW5udWxsYXRvLCBzZSDDqCBlc2NsdXNvIG8gc2Ugc2kgdG9nbGllLiBBIGZpbmUgdG9ybmVvIGdsaSBhcmJpdHJpIHJpbWFzdGkgZmlybWFubyBpbCBwYWdhbWVudG86IHByZW1pIHNlY29uZG8gbCdvcmRpbmUgZmluYWxlLCBmZWUgYWdsaSBhcmJpdHJpIHJpbWFzdGksIGwnZWNjZWRlbnphIHRvcm5hIGFsIGdpb2NhdG9yZTsgY2hpIGZpcm1hIGRvcG8gY29udHJvbGxhIGRlc3RpbmF0YXJpIGUgaW1wb3J0aTsgbGEgY29tbWlzc2lvbmUgZGkgcmV0ZSBsYSBwYWdhIGxhIGRlc3RpbmF6aW9uZSBwacO5IGdyYW5kZS4gTCdvcmdhbml6emF0b3JlIHB1w7IgYW5udWxsYXJlIGUgcmltYm9yc2FyZSB0dXR0aTsgc2UgcmVzdGFubyB0cm9wcG8gcG9jaGkgYXJiaXRyaSBsJ2FubnVsbGFtZW50byBwYXJ0ZSBkYSBzb2xvLiBQb3J0YWZvZ2xpIGNpZnJhdGkgbmVsIGJyb3dzZXIgY29uIGxhIGNoaWF2ZSBkZWwgcHJvZmlsbzsgbW9uZXJvLXRzIHNpIGNhcmljYSBzb2xvIHF1YW5kbyBzZXJ2ZS4gaWwgbm9kbyBNb25lcm8gKGNoZSBwZXJtZXR0YSBsZSByaWNoaWVzdGUgZGFsIGJyb3dzZXIpIHNpIHNjZWdsaWUgbmVsbGUgaW1wb3N0YXppb25pLCBzZW56YSBub2RvIHByZWRlZmluaXRvOyBuZWxsZSBpbXBvc3Rhemlvbmkgbm9kbyBlIGluZGlyaXp6byBwZXIgcHJlbWkgZSBmZWUu
- [ ] **VG9ybmVpIGEgcHJlbWksIGZhc2UgMzogZHVlbGxpIGVzZWd1aXRpIGRhZ2xpIGFyYml0cmkgKGJyYW5jaCBkYXJrbmVzcy1vZi1lbmlnbWEp**: bmVpIHRvcm5laSBhIHByZW1pIG9nbmkgcGFydGl0YSBsYSBlc2VndWUgaWwgYnJvd3NlciBkaSB1biBhcmJpdHJvIChpbCBwcmltbyBjb2xsZWdhdG8gbmVsbCdvcmRpbmUgZGVsbGEgcGFydGl0YSk6IG9nbmkgZ2lvY2F0b3JlIHZlZGUgc29sbyBsZSBzdWUgY2FydGUgbmFzY29zdGUgKHZpc3RhIGZpbHRyYXRhIGNvbWUgc3VsIHNlcnZlciBkaSBFRE9Qcm8pLCBsZSBtb3NzZSBzb25vIGZpcm1hdGUgYSBjYXRlbmEsIHNlZWQgY29uIGltcGVnbmkgZGkgYXJiaXRybyBlIGdpb2NhdG9yaSwgY29uIGxhIHBhcnRlIGRlbGwnYXJiaXRybyBzZWdyZXRhIGZpbm8gYSBmaW5lIHBhcnRpdGEgKGNvbnRyb2xsYXRhIGRhIG9nbmkgZ2lvY2F0b3JlLCBhdnZpc28gc2Ugbm9uIGNvcnJpc3BvbmRlIGFsbCdpbXBlZ25vKTsgYWwgbWVnbGlvIGRpIE4gY29uIGlsIFNpZGUgRGVjayBjb250cm9sbGF0byBzdWxsYSBkZWNrbGlzdCByZWdpc3RyYXRhOyAzIG1pbnV0aSBwZXIgdG9ybmFyZSBkb3BvIHVubyBzY29sbGVnYW1lbnRvOyBzZSBsJ2FyYml0cm8gc2UgbmUgdmEgdW4gYWx0cm8gcmlwcmVuZGUgaWwgZHVlbGxvIGRhbCBzYWx2YXRhZ2dpbyBjaWZyYXRvIHBlciBnbGkgYXJiaXRyaTsgaWwgcmlzdWx0YXRvIGxvIGZpcm1hIGwnYXJiaXRybyAobmllbnRlIHJpc3VsdGF0aSBkZWkgZ2lvY2F0b3JpIG5lIGNvbnRlc3RhemlvbmksIGFzc2VuemEgZGVjaXNhIGRhbGwnYXJiaXRybyk7IG5lc3N1bm8gc3BldHRhdG9yZTsgcmVwbGF5IGNvbXBsZXRpIGRpIHR1dHRpIGkgZHVlbGxpIHNvbG8gYSBmaW5lIHBhcnRpdGEgKHRyYSB1biBkdWVsbG8gZSBsJ2FsdHJvIG5lc3N1bm8gdmVkZSBsYSBsaXN0YSBkZWxsJ2F2dmVyc2FyaW8pOyB1bmEgY2FydGEgY2hlIGZhIHZpbmNlcmUgaWwgTWF0Y2ggKGVzLiBWaWN0b3J5IERyYWdvbikgY2hpdWRlIHR1dHRhIGxhIHBhcnRpdGE7IGNhcnRlIHBlcnNvbmFsaXp6YXRlIHBlcm1lc3NlIHNlIGxlIHJlZ29sZSBkZWwgdG9ybmVvIGxvIGRpY29ubyAoQWxsb3cgdW5vZmZpY2lhbCBjYXJkcyk6IGltcHJvbnRhIGRlbCBsb3JvIGNvbnRlbnV0byBwdWJibGljYXRhIGFsbCdpc2NyaXppb25lIGUgY29udHJvbGxhdGEgZGFsbCdhcmJpdHJvLCBjaGUgbGUgY2FyaWNhIG5lbCBtb3RvcmUsIG1lbnRyZSBsJ2F2dmVyc2FyaW8gcmljZXZlIHVuYSBjYXJ0YSBzb2xvIHF1YW5kbyBjb21wYXJlIG5lbGxhIHN1YSB2aXN0YQ==
- [ ] **VG9ybmVpIGEgcHJlbWkgc3UgTW9uZXJvIHZlcmkgKGJyYW5jaCBkYXJrbmVzcy1vZi1lbmlnbWEp**: ZG9wbyBsYSBwcm92YSBjb21wbGV0YSBzdSBzdGFnZW5ldCAodG9ybmVvIGRpIDQgZ2lvY2F0b3JpIGNvbiAzIGFyYml0cmk6IGRlcG9zaXRpIG11bHRpZmlybWEsIHNlbWlmaW5hbGkgZSBmaW5hbGUgZXNlZ3VpdGUgZGFnbGkgYXJiaXRyaSwgcHJlbWlvIHBhZ2F0byBjb24gMiBmaXJtZSBzdSAzKSBpIHRvcm5laSBhIHByZW1pIHVzYW5vIHNvbG8gbGEgcmV0ZSBwcmluY2lwYWxlIGRpIE1vbmVybzogaW5kaXJpenppIG5vcm1hbGksIG5vZGkgcHViYmxpY2kgY29uIENPUlMgcHJlc2kgZGEgbW9uZXJvLmZhaWwgZSBwcm92YXRpIGRhbCBicm93c2VyOiBIZWxpb3MgbmUgc2NlZ2xpZSB1bm8gYSBjYXNvIGNoZSByaXNwb25kZSBlIHBhc3NhIGEgdW4gYWx0cm8gc2Ugc21ldHRlIGRpIHJpc3BvbmRlcmUgKHNpbmNyb25penphemlvbmUsIGZpcm1hLCBpbnZpbyk7IGNoaSBtZXR0ZSB1biBub2RvIHN1byBuZWxsZSBpbXBvc3RhemlvbmkgdXNhIHNvbG8gcXVlbGxvLCB0b2x0aSBpbCBwcm94eSBkaSBzdmlsdXBwbyBlIG9nbmkgcmlmZXJpbWVudG8gYWxsYSByZXRlIGRpIHByb3Zh
- [ ] **Tornei TCG/OCG**: Online Duel → Tournaments. Torneo con i propri mazzi, da 4 a 64 giocatori: turni svizzeri (numero dalla tabella ufficiale o scelto dall'host) con top 8/top 4/nessun top cut, eliminazione diretta o doppia eliminazione. Iscrizione con un codice o dall'elenco dei tornei pubblici; decklist (Main, Extra, Side) bloccata all'iscrizione e controllata con la banlist, sui relay va solo la sua impronta; a ogni partita l'avversario la verifica e controlla che il mazzo giocato venga da quella (side solo tra le carte registrate). Abbinamenti deterministici dal codice e dalle chiavi degli iscritti, spareggi OMW% e OOMW%, bye = vittoria 2-0. Risultati mandati da tutti e due i giocatori; se sono diversi decide l'organizzatore; un risultato solo vale dopo 10 minuti; avversario assente da 10 minuti = vittoria. Tempo del turno facoltativo (solo svizzera: a tempo scaduto conta il punteggio in game, pari = pareggio da 1 punto). Ritiro (drop), l'organizzatore può togliere un iscritto prima dell'inizio. L'organizzatore è scritto nel codice del torneo (16 caratteri): nessun altro può farsi passare per lui.

### Account management
- [ ] **Creare account crypto**: ogni utente ha un account generato con un trng di 24 words le prime 12 andranno poi a costituire 
- [ ] **Profilo salvato su Nostr**: deck, combo, spreadsheet, cube, draft giocati contro i bot (pool, deck, risultati), sleeve, gemme Pendulum e Moai sono salvati cifrati con il profilo e tornano importandolo su un altro browser; le cancellazioni si propagano; gli elementi grandi si spezzano in parti e si riuniscono.
- [ ] **Seed veramente casuale**: "New profile" crea le 12 parole dal rumore fisico (webcam, microfono, movimenti del mouse), con la logica di Noise TRNG e la finestra in stile Helios.
- [ ] **Wallets**: Settings → Profile → Wallets mostra un indirizzo Ethereum e uno Monero derivati dalle parole del profilo come Cake Wallet, con i saldi (ETH da RPC pubblico, XMR scansionando i blocchi nel browser). In Advanced: passphrase, seed Monero a 25 parole, rescan.
- [ ] **Accesso con OneKey KeyTag e wallet del browser**: in Wallets (e in Import profile) si rifanno i buchi del proprio KeyTag su una piastra (12 buchi per riga in tre gruppi da 4 come sulla piastra, da 2048 a 1; 12 o 24 parole, controllo del checksum) e le parole diventano il profilo; "Connect browser wallet" collega un'estensione (OneKey, MetaMask, Rabby… con EIP-6963) e ne mostra indirizzo e saldo ETH, ripreso alla riapertura e scollegabile. All'account si accede solo con le parole ("Log in with seed words") o con il KeyTag: il wallet del browser serve solo a pagare il gas, non fa entrare.
- [ ] **Schede dei giocatori**: ogni giocatore ha un'immagine del profilo, una frase e una scheda pubblica (evento Nostr firmato): cliccando un amico, una richiesta, un avversario recente o un nome in classifica si apre la scheda con statistiche ELO (posizione, rating, vittorie, ultimi duelli), i mazzi che gioca online (nel deck viewer), "Add friend" o "Accept" e "Send XMR" (link monero: per il proprio wallet) se ha scelto di mostrare l'indirizzo Monero. Settings → Profile → Player card: immagine, frase, mostrare i mazzi e l'indirizzo XMR, "View my card".
- [ ] **Scheda condivisibile e personalizzabile**: la scheda del giocatore ha colore e motivo del fascione scelti da chi la crea (Settings → Profile → Player card: 8 colori o uno a scelta, Rays/Grid/Waves/Hexagons/Stars/Plain), cerchio della percentuale di vittorie, rating massimo, ultimi duelli a pallini e mazzi con la copertina; "Share" (o "Copy my card link") dà un link breve https://ygoweb.eu/#p/<10 caratteri> che apre solo la scheda, con "Open Helios" per entrare.
- [ ] **Titoli dagli scacchi**: in base all'ELO ogni giocatore ha un titolo (Class C/B/A, Expert, Candidate Master, Helios Master, International Master, Grandmaster; soglie sulla scala di Helios, da 1450 a 1900); da Candidate Master in su il titolo resta anche se il rating scende (conta il rating massimo). Il titolo è sulla scheda e in Settings → Profile (con i punti al titolo successivo) e, in partita online, titolo ed ELO stanno accanto al nome come su chess.com.
- [ ] **Username unici on-chain**: ogni username è unico (senza distinzione tra maiuscole e minuscole, "Duelist" escluso) e intestato a un wallet sul registro Ethereum contracts/HeliosNames.sol (OpenZeppelin, senza admin né commissioni, commit-reveal contro il furto del nome). Al primo avvio con il registro attivo ognuno sceglie un nome libero e lo paga (gas) con il wallet del profilo o del browser, oppure chiede a un amico di pagarlo (firma EIP-712 gratis, richiesta cifrata su Nostr, "Asked to pay" nella scheda Friends). Chi non ha uno username verificato si vede come Duelist-xxxxxx in classifica, schede, amici e partita. Il registro si deploya dalla pagina #deploy-names e l'indirizzo va in src/data/names-config.js.
- [ ] **Card NFT on-chain numerata**: la player card di Helios diventa un NFT soulbound con l'immagine SVG generata on-chain, con gli stessi dati della scheda: username, immagine del profilo, colore, motivo, frase, wallet ETH e XMR, ranking (titolo, ELO, rating massimo e Duel classificati: fotografia del momento del conio o dell'aggiornamento) e i 3 mazzi della scheda con la copertina (immagini salvate on-chain con SSTORE2). Ogni username ha un numero progressivo (#1, #2…) e i primi 100 sono OG. Da Settings → Profile → Username: "Mint my on-chain card" (anche pagato da un amico) e "Update my on-chain card", con l'avviso quando la scheda (o il ranking) non è più uguale all'NFT. Prima di firmare la finestra mostra l'anteprima esatta disegnata dal renderer del contratto (nell'aggiornamento accanto alla card di adesso).
- [ ] **Mazzi scelti sulla scheda**: in Settings → Profile → Player card si scelgono fino a 3 mazzi (tra quelli salvati e quelli giocati online, con la copertina) da mostrare sulla scheda e sulla card NFT; senza scelta valgono i 3 giocati online più di recente.
- [ ] **Registro username attivo su Ethereum mainnet**: HeliosNames è deployato su mainnet a 0x8539D33A42cf1f2ACDD72DEBD3e31A75C9F136C6 (blocco 26451515, renderer 0x7F54c5e0052c78E0f419bfc5CBFFA1ffB74B208f, sorgente verificato su Sourcify, initcode identico alla build del progetto a parte i metadata). L'indirizzo è in src/data/names-config.js: da questa versione username verificati e card NFT sono accesi per tutti.
- [ ] **Con il wallet del browser collegato c'è solo quello per Ethereum**: se è collegato MetaMask (o OneKey, Rabby…), nella finestra Wallets il wallet ETH derivato dalle parole di Helios non si mostra più (restano Monero e il wallet del browser) e per username e card NFT si paga e si firma solo con il wallet del browser ("My Helios wallet" non viene proposto). Scollegando il wallet del browser torna il wallet ETH di Helios.
- [ ] **Le parole sono l'account**: entrando con le 12 parole (o KeyTag, nsec, backup con password) si ritrova tutto l'account: username on-chain, scheda (immagine, frase, colori, mazzi scelti), rating, amici, mazzi e card personalizzate; i dati della scheda del profilo di prima non restano. Se il wallet del browser collegato (MetaMask…) ha uno username registrato con un altro account, la finestra Wallets lo dice ("This wallet is DuPont9029 #1 on another Helios account") con il pulsante "Log in with the seed words"; se invece è dello stesso account, collegandolo lo username si prende subito.

### App
- [ ] **Release su Arweave**: workflow manuale `Arweave release` (Actions > Run workflow, con il tag): carica l'Helios.html della release su Arweave con Turbo (crediti o AR del wallet), sposta il nome ArNS (su Solana, chiave controller dell'ANT) sul nuovo file e aggiunge il link alle note della release. Servono i secret ARWEAVE_JWK e SOLANA_KEYPAIR e la variabile ARNS_NAME.

---

## 3. Implementate e verificate

### Duello
- [x] **Ricerca nel log**: si può cercare nel log della partita.

### Deck
- [x] **Nomi lunghi che scorrono**: nella schermata dei deck, un nome troppo lungo (che finisce in "...") scorre di lato quando il cursore è sulla cella del deck.

### Duello e motore
- [x] * **Tipo di effetto nelle finestre di chain**: le finestre aperte durante la partita per attivare un effetto in chain dicono di che tipo di effetto si tratta. Es: --da aggiungere esempio di altro sim--.

### Replay e spettatori
- [x] * **Spettatori**: guardare una partita in corso, visualizzata come un replay.

### Online e formati
- [x] * **Queue standard**: coda di matchmaking standard.

### Contenuti per iniziare
- [x] * **Decklist base**: decklist base incluse nel gioco, di livello base.

### Trainer
- [x] **Nuovo Trainer**: interfaccia e funzionalità ispirate a https://ygopocket.com/combos, con le feature che il client già aveva e l'ispirazione da https://www.masterduelmeta.com/combos-and-counters#spreadsheets.

### App
- [x] **Flag beta e versione 1.0**: indicazione che l'app è una beta, con la versione portata a 1.0.
- [x] **Versione per telefono**: lo stesso Helios (e lo stesso Helios.html) su un telefono usa un'interfaccia per il touch, in verticale e girato: duello col campo 3D, home, deck builder a schede con la scheda della carta (pressione lunga al posto del tasto destro), pagine su una colonna, tavolo del draft. Icone sempre centrate nei bottoni.
