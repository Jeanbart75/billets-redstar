(function () {
  'use strict';
  var key = 'redstar-personal-invitation';
  var session;
  try { session = JSON.parse(localStorage.getItem(key)); } catch (_) { session = null; }
  async function request(ticketOp, fields, credentials) {
    var response = await fetch(window.REDSTAR_CONFIG.apiUrl, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ticketOp: ticketOp}, fields, credentials || session))
    });
    var result = await response.json();
    if (!result.ok) throw new Error(result.error || 'Accès aux billets impossible.');
    return result.data;
  }
  window.personalTickets = {
    forget: function () { session = null; localStorage.removeItem(key); },
    active: function (id) { return !!session && session.member === id; },
    accept: async function (member, token) {
      var credentials = {member: member, token: token};
      var result = await request('verify', {}, credentials);
      if (result.member !== member) throw new Error('Le serveur des invitations doit être mis à jour.');
      localStorage.setItem(key, JSON.stringify(credentials));
      session = credentials;
    },
    list: async function () {
      var result = await request('list');
      if (!Array.isArray(result.items)) throw new Error('Le serveur des invitations doit être mis à jour.');
      return result.items;
    },
    upload: async function (file, fields) {
      if (!file || !file.size || file.size > 5000000) throw new Error('Choisis un billet de 5 Mo maximum.');
      var content = await new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () { resolve(reader.result.split(',')[1]); };
        reader.onerror = function () { reject(new Error('Lecture du fichier impossible.')); };
        reader.readAsDataURL(file);
      });
      var result = await request('upload', Object.assign({}, fields, {type:file.type, content:content}));
      if (!result.available) throw new Error('Le serveur des invitations doit être mis à jour.');
    },
    download: async function (fields) {
      var result = await request('download', fields);
      var bytes = Uint8Array.from(atob(result.content), function (c) { return c.charCodeAt(0); });
      var link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], {type: result.type}));
      link.download = 'Billet-Red-Star-' + fields.match + '.' + ({'application/pdf':'pdf','image/png':'png','image/jpeg':'jpg'}[result.type]);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(link.href); }, 60000);
    }
  };
})();
