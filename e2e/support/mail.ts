// A stand-in for a company's mail server, on this computer and without
// encryption. A test starts its own, and reads what it's sent.
import { createServer, type AddressInfo } from 'node:net';

export interface Email {
  from: string;
  to: string;
  subject: string;
  text: string;
}

/** Undoes quoted-printable, which keeps lines short enough for email. */
function decode(value: string) {
  const bytes = value.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

function read(from: string, to: string, data: string): Email {
  const text = /Content-Type: text\/plain[^]*?\r\n\r\n([^]*?)\r\n--/.exec(data)?.[1] ?? '';
  return { from, to, subject: /^Subject: (.*)\r$/m.exec(data)?.[1] ?? '', text: decode(text) };
}

export async function startMailServer() {
  const inbox: Email[] = [];
  const server = createServer((socket) => {
    const say = (line: string) => socket.write(`${line}\r\n`);
    let from = '';
    let to = '';
    let waiting = '';
    let writing = false;
    socket.setEncoding('latin1');
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: string) => {
      waiting += chunk;
      for (;;) {
        const end = writing ? '\r\n.\r\n' : '\r\n';
        const at = waiting.indexOf(end);
        if (at < 0) {
          return;
        }
        const said = waiting.slice(0, at);
        waiting = waiting.slice(at + end.length);
        if (writing) {
          writing = false;
          inbox.push(read(from, to, said));
          say('250 taken');
          continue;
        }
        const address = /<(.*?)>/.exec(said)?.[1] ?? '';
        switch (said.split(' ')[0]) {
          case 'MAIL':
            from = address;
            break;
          case 'RCPT':
            to = address;
            break;
          case 'DATA':
            writing = true;
            say('354 go ahead');
            continue;
          case 'QUIT':
            say('221 bye');
            socket.end();
            return;
        }
        say('250 ok');
      }
    });
    say('220 mail ready');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    /** The emails to someone so far. */
    to: (address: string) => inbox.filter((email) => email.to === address),
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
