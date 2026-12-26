// YPM's file API is atomic replacement only. Keep each rewrite small and
// use a fresh segment per plugin session to avoid clobbering earlier data.
export function createLog(db, clock = Date.now, lookup = id=>db[id]) {
  const session = clock().toString(36) + '-' + Math.random().toString(36).slice(2, 9)
  const latest = new Map()
  let seq = 0,
    segment = 0,
    buffer = '',
    file = '',
    day = '',
    pending = null,
    current = null
  function emit(event, id, fields) {
    try {
      const row = lookup(id)
      const time = new Date(clock())
      const date = new Date(+time - time.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
      if (day !== date || buffer.length >= 64000) {
        day = date
        file = 'logs/' + date + '-' + session + '-' + ++segment + '.jsonl'
        buffer = ''
      }
      const line =
        JSON.stringify({
          v: 1,
          at: time.toISOString(),
          session,
          event,
          id,
          title: row.name,
          artist: row.artist,
          category: row.category,
          ...fields,
        }) + '\n'
      host.files.write(file, buffer + line)
      buffer += line
    } catch {
      /* A logging failure must never prevent playback. */
    }
  }
  function begin(id, quality) {
    const job = { id, quality, request: session + '-' + ++seq, begin: clock() }
    if (pending?.id === id) {
      pending.job = job
      job.play = pending.play
    }
    latest.set(id, job)
    return job
  }
  function finish(job, result, error = null) {
    job.end = clock()
    job.source = result?.source || null
    job.resolveMs = Math.max(0, job.end - job.begin)
    job.error = error || (!job.source ? 'exhausted' : null)
    job.attempts = result?.attempts || []
    emit('resolution', job.id, {
      request: job.request,
      play: job.play || null,
      quality: job.quality,
      source: job.source,
      resolveMs: job.resolveMs,
      error: job.error,
      attempts: job.attempts,
    })
    if (pending?.job === job && job.error) cancel('resolution_failed')
  }
  function own(t) {
    return t?.source === 'musicbridge' && lookup(t.id)?.ids ? t.id : null
  }
  function cancel(reason) {
    if (pending)
      emit('not_started', pending.id, {
        play: pending.play,
        request: pending.job?.request || null,
        reason,
        observedMs: Math.max(0, clock() - pending.at),
      })
    pending = null
  }
  function playback({ track, playing, position }) {
    const id = own(track)
    if (pending && (id !== pending.id || !playing))
      cancel(!playing ? 'stopped_or_paused' : 'changed')
    if (!id || id !== current) current = null
    if (!id || !playing || current === id || pending || position > 0) return
    const job = latest.get(id)
    pending = {
      id,
      play: session + '-p' + ++seq,
      at: clock(),
      job: job?.used || job?.error ? null : job,
    }
    if (pending.job) pending.job.play = pending.play
    emit('play_request', id, { play: pending.play, request: pending.job?.request || null })
  }
  function nowPlaying({ track }) {
    const id = own(track)
    if (pending && id !== pending.id) cancel('changed')
    current = id
    if (!id) return
    const now = clock()
    const job = pending?.job || latest.get(id)
    const fresh = job && !job.used && job.source
    const observedMs = pending ? Math.max(0, now - pending.at) : null
    // YPM 3.1 delays both the first playback notification and cold stream
    // resolution by 300 ms. Do not count earlier prefetch as user wait.
    const direct =
      fresh && (pending ? Math.abs(job.begin - pending.at) <= 250 : now - job.begin < 500)
    const timing = direct
      ? 'stream_to_first_position'
      : pending
        ? 'playback_event_to_first_position'
        : 'unknown'
    const startupMs = direct ? Math.max(0, now - job.begin) : observedMs
    let source = fresh ? job.source : null
    if (!source)
      try {
        source = host.storage.get('last:' + id) || null
      } catch {}
    emit('started', id, {
      play: pending?.play || session + '-p' + ++seq,
      request: fresh ? job.request : null,
      source,
      attribution: fresh ? 'resolved' : source ? 'last_known' : 'unknown',
      timing,
      startupMs,
      resolveMs: fresh ? job.resolveMs : null,
      attempts: fresh ? job.attempts : [],
    })
    if (job) job.used = true
    pending = null
  }
  return { begin, finish, playback, nowPlaying }
}
