'use strict';
const assert = require('assert');
const register = require('../manager/service/renewal');
const hour = 3600000, week = 168 * hour;
let now = Date.now(), saved, schedule, handlers, launches = 0, completions = 0;
let allowRestart = true, online = true, accepted = true, allowCreate = true, allowCancel = true;
Date.now = () => now;
const copy = o => JSON.parse(JSON.stringify(o));

function restart() {
    handlers = {};
    register({
        register(name, fn) { handlers[name] = fn; },
        call(uri, data, callback) {
            let r = {returnValue:true};
            switch (uri.split('/').pop()) {
            case 'putKind': assert(data.private); break;
            case 'get': r.results = saved ? [copy(saved)] : []; break;
            case 'put': {
                const state = data.objects[0];
                assert(state._id.length <= 16);
                if (saved) assert.strictEqual(state._rev, saved._rev);
                saved = copy(state);
                saved._rev = (saved._rev || 0) + 1;
                r.results = [{rev:saved._rev}];
                break;
            }
            case 'create':
                assert(data.start && data.replace && data.activity.type.persist);
                assert.strictEqual(data.activity.schedule.interval, '6h');
                assert.strictEqual(data.activity.callback.method,'luna://test.service/renewalTick');
                if (allowCreate) schedule = data.activity;
                r.returnValue = allowCreate;
                break;
            case 'complete':
                assert(data.restart && data.activityName === schedule.name);
                r.returnValue = allowRestart;
                completions++;
                break;
            case 'cancel': r.returnValue = allowCancel; break;
            case 'getStatus': r.isInternetConnectionAvailable = online; break;
            case 'launch':
                assert.strictEqual(uri,'luna://com.webos.applicationManager/launch');
                assert.deepStrictEqual(data, {id:'com.palmdts.devmode',params:{extend:true}});
                launches++;
                r.returnValue = accepted;
                break;
            default: throw Error(uri);
            }
            callback({payload:r});
        }
    }, 'test.service', (action, ticket, cb) => cb(ticket === 'ok'));
}
function invoke(fn,payload) {
    let reply;
    fn({payload,respond(r) { assert(!reply); reply = r; }});
    assert(reply);
    return reply;
}
const command = (action,ticket='ok') => invoke(handlers.renewal,{action,ticket});
const tick = (s=schedule) => invoke(handlers.renewalTick,
    {...s.callback.params, $activity:{activityId:completions+1,name:s.name}});

restart();
assert.strictEqual(command('on','invalid').reason,'auth');
assert.strictEqual(command('status').enabled,false);
allowCreate = false;
assert.strictEqual(command('on').reason,'schedule');
assert.strictEqual(command('status').enabled,false);
allowCreate = true;
assert(command('on').enabled);
assert.strictEqual(launches,0);
const first = schedule;
restart();
assert.strictEqual(tick().lastSent,now);
now += 6 * hour;
assert.strictEqual(tick().lastCheck,now);
assert.strictEqual(launches,1);
now += week;
online = false;
assert.strictEqual(tick().result,'offline');
assert.strictEqual(launches,1);
online = true;
now += 6 * hour;
accepted = false;
assert.strictEqual(tick().result,'rejected');
accepted = true;
now += 6 * hour;
assert.strictEqual(tick().lastSent,now);
assert.strictEqual(completions,5);
assert.strictEqual(launches,3);
allowRestart = false;
assert.strictEqual(tick().scheduleError,true);
allowCancel = false;
assert.strictEqual(command('off').reason,'cancel');
restart();
now += week;
assert.strictEqual(tick().reason,'inactive');
assert.strictEqual(launches,3);
assert(command('on').enabled);
assert.strictEqual(tick(first).reason,'inactive');
allowCancel = true;
assert.strictEqual(command('off').enabled,false);
assert.strictEqual(command('now').enabled,false);
assert.strictEqual(launches,4);
console.log('Renewal controls, persistence, offline retry and cancellation passed');
