# Pizzalonga, tessera fedeltà

Un timbro per ogni pizza; ogni 10 timbri una pizza margherita gratis.

- **Cliente** (`/`): si iscrive con nome e telefono e riceve la tessera con QR. La pizza si riempie un trancio per timbro, in tempo reale.
- **Host** (`/host`): un solo account con il controllo completo. Scansiona il QR, aggiunge o toglie timbri, riscuote le margherite, annulla qualsiasi movimento, crea, modifica, blocca ed elimina clienti, scarica il registro in CSV.
- **Apple Wallet**: pass firmato che si aggiorna da solo, con notifica, a ogni timbro.

## Avvio

Serve Node 22.13 o successivo.

```sh
npm ci
cp .env.example .env   # compila BASE_URL, HOST_EMAIL, HOST_PASSWORD
npm start
npm test
```

In locale imposta `BASE_URL=http://localhost:3000`. Senza `HOST_PASSWORD` la password provvisoria viene scritta nel log al primo avvio. Per reimpostare l'account: `npm run host -- email@esempio.it`.

## Pubblicazione

Va bene qualunque hosting che esegua un container (`Dockerfile` incluso) e offra **https** e un **disco persistente** montato su `/data`: lì c'è il database. Senza disco persistente i timbri si perdono a ogni riavvio. Usa una sola istanza e fai copie di backup di `/data`.

Le variabili sono in `.env.example`; sull'hosting si può incollare il contenuto PEM dei certificati al posto del percorso. `TRUST_PROXY=1` quando l'hosting mette un proxy https davanti all'app.

L'app raccoglie nome e telefono: prima di aprirla al pubblico serve la tua informativa privacy.

## Attivare Apple Wallet

Apple accetta solo pass firmati con un certificato proprio, disponibile agli iscritti all'[Apple Developer Program](https://developer.apple.com/programs/) (a pagamento).

1. Crea la chiave e la richiesta di certificato:
   ```sh
   cd wallet
   openssl req -new -newkey rsa:2048 -nodes -keyout signerKey.pem -out request.csr -subj "/CN=Pizzalonga"
   ```
2. Su developer.apple.com, in Certificates, Identifiers & Profiles, crea un **Pass Type ID** (es. `pass.it.pizzalonga.tessera`) e il suo certificato, caricando `request.csr`. Scarica `pass.cer`.
3. Converti il certificato e guarda quale intermedio Apple lo ha emesso (`OU=G4` o altro):
   ```sh
   openssl x509 -inform DER -in pass.cer -out signerCert.pem
   openssl x509 -in signerCert.pem -noout -issuer
   ```
4. Scarica quell'intermedio "Worldwide Developer Relations" da [Apple PKI](https://www.apple.com/certificateauthority/), convertilo e verifica la coppia:
   ```sh
   openssl x509 -inform DER -in AppleWWDRCAG4.cer -out wwdr.pem
   openssl verify -partial_chain -CAfile wwdr.pem signerCert.pem
   ```
5. Compila `APPLE_PASS_TYPE_ID` e `APPLE_TEAM_ID` e riavvia. Il log dice "Apple Wallet: attivo" e sulla tessera compare "Aggiungi ad Apple Wallet".

Il certificato scade: rinnovalo in tempo, altrimenti i pass non si aggiornano più. Prima del lancio sostituisci il pulsante con il [badge ufficiale Apple](https://developer.apple.com/wallet/add-to-apple-wallet-guidelines/). I file in `wallet/` non finiscono su git.

**Senza certificato, da iOS 27:** apri la scheda del cliente su un altro schermo, "Mostra la tessera al cliente", poi sull'iPhone Wallet, +, "Crea un pass" e inquadra il codice da timbrare. Il QR funziona in cassa, ma quel pass non mostra i timbri aggiornati.

## Struttura

`src/store.js` contiene regole e registro dei movimenti (il saldo si ricava sempre dal registro), `src/wallet.js` pass e notifiche Apple, `src/app.js` le API, `public/` le pagine. `npm run assets` rigenera icone e immagini del pass.
