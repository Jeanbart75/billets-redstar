/* Le fichier reste dans le Drive de la personne qui le dépose. */
(function () {
  'use strict';
  if (window.REDSTAR_CONFIG.driveClientId) {
    var script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    document.head.appendChild(script);
  }

  function authorize(clientId) {
    return new Promise(function (resolve, reject) {
      if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
        reject(new Error('Connexion à Google indisponible. Réessaie dans un instant.'));
        return;
      }
      window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: function (response) {
          if (response.access_token) resolve(response.access_token);
          else reject(new Error('Autorisation Google refusée.'));
        },
        error_callback: function () { reject(new Error('Connexion Google interrompue.')); }
      }).requestAccessToken();
    });
  }

  window.shareRedStarTicket = async function (clientId, file, email, attach) {
    if (!file || !file.size || file.size > 5000000 || !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
      throw new Error('Choisis un PDF, un JPEG ou un PNG de 5 Mo maximum.');
    }
    var token = await authorize(clientId);
    async function request(url, method, body, type) {
      var res = await fetch(url, { method: method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': type }, body: body });
      if (!res.ok) throw new Error('Google Drive a refusé la demande (' + res.status + '). Vérifie le compte et l’adresse du destinataire.');
      return res.json();
    }
    var boundary = 'redstar_' + crypto.randomUUID();
    var body = new Blob(['--' + boundary + '\r\nContent-Type: application/json\r\n\r\n', JSON.stringify({name:file.name}),
      '\r\n--' + boundary + '\r\nContent-Type: ' + file.type + '\r\n\r\n', file, '\r\n--' + boundary + '--\r\n']);
    var created = await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', 'POST', body, 'multipart/related; boundary=' + boundary);
    var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(created.id);
    try {
      await request(url + '/permissions?sendNotificationEmail=false', 'POST', JSON.stringify({type:'user', role:'reader', emailAddress:email}), 'application/json');
      if (!await attach(created.id)) throw new Error('Billet non associé. Actualise la liste avant de réessayer.');
    } catch (error) {
      try { await request(url, 'PATCH', JSON.stringify({trashed:true}), 'application/json'); }
      catch (_) { throw new Error('Envoi interrompu. Vérifie le fichier et son partage dans ton Drive.'); }
      throw error;
    }
  };
})();
