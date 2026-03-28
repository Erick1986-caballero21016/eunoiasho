const https = require("https");

exports.handler = async function (event) {
  const shipment = event.queryStringParameters?.shipment;
  if (!shipment) {
    return { statusCode: 400, body: JSON.stringify({ error: "Falta shipment" }) };
  }

  try {
    const url = `https://tracking.goboxful.com/?shipment=${shipment}`;
    const html = await fetchHtml(url);

    // ESTRATEGIA PRINCIPAL: extraer shipmentInfo JSON del HTML
    const regex = /"shipmentInfo"\s*:\s*({[\s\S]*?)(?=,\s*"states"\s*:)/;
    const match = html.match(regex);

    if (match && match[1]) {
      try {
        let jsonStr = match[1];
        // Limpiar y parsear el JSON
        const shipmentInfo = JSON.parse(jsonStr);
        const shipment_data = shipmentInfo.shipment || shipmentInfo;
        const statusHistory = shipment_data.statusHistory || shipment_data.status_history || [];

        if (statusHistory.length > 0) {
          const pasosOrden = ["Creado", "Registrado", "Recolectado", "Ruta a destino", "Entregado"];
          
          // Mapear eventos reales a nuestros 5 pasos
          const steps = pasosOrden.map(title => {
            const event = statusHistory.find(e => {
              const desc = (e.statusDescription || e.description || e.status || '').toLowerCase();
              return desc.includes(title.toLowerCase().split(' ')[0]);
            });
            if (event) {
              const fecha = event.date ? new Date(event.date).toLocaleString('es-HN', {
                day: '2-digit', month: 'short', year: 'numeric',
                hour: '2-digit', minute: '2-digit', hour12: true
              }) : 'Completado';
              return { title, date: fecha, done: true };
            }
            return { title, date: 'Pendiente', done: false };
          });

          // Propagar: si un paso posterior está done, los anteriores también
          let last = -1;
          steps.forEach((s, i) => { if (s.done) last = i; });
          steps.forEach((s, i) => { if (i <= last && !s.done) { s.done = true; s.date = 'Completado'; } });

          return {
            statusCode: 200,
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
            body: JSON.stringify({
              steps,
              paqueteria: shipment_data.courier || 'Forza Delivery Express',
              cliente: shipment_data.customerName || '',
              destino: shipment_data.customerAddress || ''
            })
          };
        }
      } catch(parseErr) {
        // JSON malformado, intentar fallback
      }
    }

    // FALLBACK: buscar "states" JSON alternativo
    const statesRegex = /"states"\s*:\s*(\[[\s\S]*?\])\s*[,}]/;
    const statesMatch = html.match(statesRegex);
    if (statesMatch) {
      try {
        const states = JSON.parse(statesMatch[1]);
        const pasosOrden = ["Creado", "Registrado", "Recolectado", "Ruta a destino", "Entregado"];
        const steps = pasosOrden.map(title => {
          const s = states.find(st => {
            const n = (st.name || st.title || st.status || '').toLowerCase();
            return n.includes(title.toLowerCase().split(' ')[0]);
          });
          if (s) return { title, date: s.date || s.completedAt || 'Completado', done: true };
          return { title, date: 'Pendiente', done: false };
        });
        let last = -1;
        steps.forEach((s, i) => { if (s.done) last = i; });
        steps.forEach((s, i) => { if (i <= last && !s.done) { s.done = true; s.date = 'Completado'; } });
        return {
          statusCode: 200,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify({ steps, paqueteria: 'Forza Delivery Express' })
        };
      } catch(e) {}
    }

    // FALLBACK TEXTO: buscar pasos en texto plano del HTML
    const pasosOrden = ["Creado", "Registrado", "Recolectado", "Ruta a destino", "Entregado"];
    const steps = pasosOrden.map(title => {
      const r = new RegExp(`${title}[\\s\\S]{0,150}?(\\d{1,2}\\s+\\w+\\s+\\d{4}[^<]{0,20}\\d{1,2}:\\d{2})`, 'i');
      const m = html.match(r);
      if (m) return { title, date: m[1].trim(), done: true };
      if (html.includes(`${title}</`) || html.includes(`>${title}<`)) return { title, date: 'Completado', done: true };
      return { title, date: 'Pendiente', done: false };
    });
    let last = -1;
    steps.forEach((s, i) => { if (s.done) last = i; });
    steps.forEach((s, i) => { if (i <= last && !s.done) { s.done = true; s.date = 'Completado'; } });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ steps, paqueteria: 'Forza Delivery Express', sinDatos: !steps.some(s => s.done) })
    };

  } catch (error) {
    // Nunca devolver 500 — siempre 200 con pasos vacíos
    const steps = ["Creado","Registrado","Recolectado","Ruta a destino","Entregado"]
      .map(t => ({ title: t, date: 'Pendiente', done: false }));
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ steps, sinConexion: true, errorMsg: error.message })
    };
  }
};

function fetchHtml(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-HN,es;q=0.9",
        "Cache-Control": "no-cache"
      },
      timeout: 12000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchHtml(res.headers.location).then(resolve).catch(reject);
        return;
      }
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("Timeout")); });
  });
}
