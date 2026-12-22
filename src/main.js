// Entry point: PROVIDER=spotify runs the Family Music server; anything else the question-answering skills.
require(process.env.PROVIDER === 'spotify' ? './spotify/server' : './server');
