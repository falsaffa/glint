import { expect, test } from 'vitest';

import { MongoReadFrom, MongoTls } from '../../gen/glint/v1/connection_pb';
import { readConnectionString } from './mongoConnectionString';

const settings = (text: string) => {
  const read = readConnectionString(text);
  if (!read.ok) {
    throw new Error(read.problem);
  }
  return read.settings;
};
const problem = (text: string) => {
  const read = readConnectionString(text);
  return read.ok ? null : read.problem;
};

test('reads an Atlas string, leaving its placeholder for the password and its options for writing', () => {
  expect(settings('mongodb+srv://glint_reader:<db_password>@cluster0.abcd.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0')).toEqual({
    address: 'mongodb+srv://cluster0.abcd.mongodb.net',
    username: 'glint_reader',
  });
});

test('reads hosts, the database, and the options Glint has a field for', () => {
  expect(
    settings(
      'mongodb://us%40er:p%40ss%3Aword@db1.example.com:27017,db2.example.com:27018/shop?replicaSet=rs0&authSource=users&TLS=false&readPreference=primary',
    ),
  ).toEqual({
    address: 'db1.example.com:27017,db2.example.com:27018',
    username: 'us@er',
    password: 'p@ss:word',
    database: 'shop',
    authDatabase: 'users',
    replicaSet: 'rs0',
    tls: MongoTls.OFF,
    readFrom: MongoReadFrom.PRIMARY,
  });
  expect(settings('  mongodb://localhost  ')).toEqual({ address: 'localhost' });
  expect(settings('mongodb://localhost/?ssl=true&readPreference=secondaryPreferred&authMechanism=SCRAM-SHA-256')).toEqual({
    address: 'localhost',
    tls: MongoTls.VERIFY,
    readFrom: MongoReadFrom.SECONDARY_PREFERRED,
  });
});

test('refuses options that name a file, skip checks, or sign in without a password, and names them', () => {
  expect(problem('mongodb://h/?tlsCAFile=/etc/passwd')).toBe(
    'Glint can’t use tlsCAFile, because it names a file on Glint’s own server.',
  );
  expect(problem('mongodb://h/?tlsCertificateKeyFile=key.pem')).toContain('tlsCertificateKeyFile');
  expect(problem('mongodb://h/?tlsInsecure=true')).toBe(
    'Glint can’t use tlsInsecure. To connect without checking the server’s certificate, remove it, and choose Require for TLS.',
  );
  expect(problem('mongodb://h/?authMechanism=MONGODB-AWS')).toBe(
    'Glint signs in to MongoDB only with a username and password, not with MONGODB-AWS.',
  );
  expect(problem('mongodb://h/?authMechanism=MONGODB-OIDC')).toContain('MONGODB-OIDC');
  expect(problem('mongodb://h/?authMechanism=MONGODB-X509')).toContain('MONGODB-X509');
  expect(problem('mongodb://h/?authMechanismProperties=AWS_SESSION_TOKEN:x')).toContain('authMechanismProperties');
  expect(problem('mongodb://h/?compressors=zlib')).toBe(
    'Glint doesn’t use the option compressors. Remove it from the connection string.',
  );
  expect(problem('mongodb://h/?readPreference=nearest')).toContain('“nearest”');
  expect(problem('mongodb://h/?tls=yes')).toBe('tls is true or false, not “yes”.');
});

test('refuses what isn’t a connection string', () => {
  expect(problem('db.example.com:27017')).toBe('A connection string starts with mongodb:// or mongodb+srv://.');
  expect(problem('mongodb://user:pw@/shop')).toBe('This connection string has no host.');
  expect(problem('mongodb://us%zz@h')).toContain('isn’t written correctly');
  expect(settings('MongoDB+SRV://x.example.com').address).toBe('mongodb+srv://x.example.com');
});
