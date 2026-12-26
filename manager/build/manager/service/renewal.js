// A persistent Activity wakes this service even when the ATL manager is closed.
// Nothing reads LG credentials. A successful launch does not prove a timer reset.
'use strict';
var http = require('http');
var DB = 'luna://com.palm.db/';
var AM = 'luna://com.palm.activitymanager/';
var NAME = 'webosatl-developer-mode-weekly';
var KEY = 'atlrenewv1';
var WEEK = 7 * 86400000;
var RETRY = 6 * 3600000;

// Only accept control requests relayed by the PIN-protected manager page.
// The nonce is single use, short-lived, and never an LG token or the manager PIN.
function confirm(action, ticket, cb) {
    if (typeof ticket !== 'string' || !/^[a-f0-9]{48}$/.test(ticket || '')) return cb(false);
    var done = false;
    function finish(ok) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cb(ok);
    }
    var timer = setTimeout(function () { finish(false); req.abort(); }, 3000);
    var req = http.request({host:'127.0.0.1', port:8792, method:'POST',
        path:'/internal/renewal', headers:{'X-ATL-Action':action,'X-ATL-Ticket':ticket}},
        function (r) { r.resume(); finish(r.statusCode === 204); });
    req.on('error', function () { finish(false); });
    req.end();
}

module.exports = function register(S, id, authorize) {
    var kind = id + '.renewal:1';
    var busy = false;
    authorize = authorize || confirm;
    function call(uri, data, cb) {
        var ended = false;
        function end(p) {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            cb(p || {});
        }
        var timer = setTimeout(function () { end({}); }, 4000);
        try { S.call(uri, data, function (r) { end(r && r.payload); }); }
        catch (err) { if (ended) throw err; end({}); }
    }
    function load(cb) {
        call(DB+'putKind', {id:kind, owner:id, private:true, indexes:[{name:'enabled',props:[{name:'enabled'}]}]}, function (k) {
            if (!k.returnValue) return cb(null);
            call(DB+'get', {ids:[KEY]}, function (r) {
                if (!r.returnValue || !Array.isArray(r.results)) return cb(null);
                var state = r.results[0] || {_kind:kind,_id:KEY,enabled:false};
                cb(state._kind === kind ? state : null);
            });
        });
    }
    function save(st, cb) {
        call(DB+'put', {objects:[st]}, function (r) {
            if (r.returnValue && r.results && r.results[0]) st._rev = r.results[0].rev;
            cb(!!r.returnValue);
        });
    }
    function schedule(generation, cb) {
        call(AM+'create', {start:true,replace:true,activity:{
            name:NAME,description:'ATL WebOS weekly Developer Mode extension',
            type:{background:true,persist:true},schedule:{interval:'6h',skip:false},
            callback:{method:'luna://'+id+'/renewalTick',params:{generation:generation}}
        }}, function (r) { cb(r.returnValue); });
    }
    function cancel(cb) { call(AM+'cancel',{activityName:NAME},cb); }
    function change(st, enabled, done) {
        if (!enabled) {
            st.enabled = false;
            delete st.generation;
            save(st, function (ok) {
                if (!ok) return done('save');
                cancel(function (r) { done(r.returnValue ? null : 'cancel'); });
            });
            return;
        }
        // Callback parameters survive reboots even if webOS assigns a new activity ID.
        var generation = require('crypto').randomBytes(16).toString('hex');
        schedule(generation,function (ok) {
            if (!ok) return done('schedule');
            st.generation = generation;
            st.enabled = true;
            st.scheduleError = false;
            save(st, function (ok) {
                if (ok) return done();
                cancel(function () { done('save'); });
            });
        });
    }
    function request(st, manual, done) {
        var now = Date.now();
        if (!manual) {
            st.lastCheck = now;
            if ((st.next || 0) > now && st.next - now <= WEEK)
                return save(st,function (ok) { done(ok ? null : 'save'); });
        }
        function record(result) {
            st.result = result;
            st.lastAttempt = now;
            st.next = now + (result === 'sent' ? WEEK : RETRY);
            if (result === 'sent') st.lastSent = now;
            save(st,function (ok) { done(ok ? null : 'save'); });
        }
        call('luna://com.palm.connectionmanager/getStatus',{},function (net) {
            if (!net.returnValue || net.isInternetConnectionAvailable !== true)
                return record(net.isInternetConnectionAvailable === false ? 'offline' : 'network');
            call('luna://com.webos.applicationManager/launch',
                {id:'com.palmdts.devmode',params:{extend:true}},
                function (r) { record(r.returnValue ? 'sent' : 'rejected'); });
        });
    }
    function restart(cb) {
        call(AM+'complete',{activityName:NAME,restart:true},cb);
    }
    function handle(action, message, generation) {
        if (busy) {
            if (action === 'tick') restart(function () {});
            return message.respond({returnValue:false,reason:'busy'});
        }
        busy = true;
        load(function (st) {
            function finish(reason) {
                busy = false;
                if (reason) return message.respond({returnValue:false,reason:reason});
                message.respond({returnValue:true,enabled:!!st.enabled,result:st.result || '',
                    scheduleError:!!(st.enabled && st.scheduleError),
                    lastSent:st.lastSent || 0,lastCheck:st.lastCheck || 0,
                    lastAttempt:st.lastAttempt || 0,next:st.next || 0});
            }
            if (!st) {
                if (action === 'tick') restart(function () {});
                return finish('storage');
            }
            if (action === 'status') return finish();
            if (action === 'on' || action === 'off') return change(st,action === 'on',finish);
            if (action === 'now') return request(st,true,finish);
            if (!st.enabled || !generation || st.generation !== generation) return finish('inactive');
            // Never use a caller-supplied ID to complete an unrelated Activity.
            restart(function (r) {
                st.scheduleError = !r.returnValue;
                request(st,false,finish);
            });
        });
    }
    S.register('renewal',function (m) {
        var p = m.payload || {};
        if (['on','off','now','status'].indexOf(p.action) < 0)
            return m.respond({returnValue:false,reason:'action'});
        authorize(p.action,p.ticket,function (ok) {
            if (!ok) return m.respond({returnValue:false,reason:'auth'});
            handle(p.action,m);
        });
    });
    S.register('renewalTick',function (m) {
        var p = m.payload || {}, act = p.$activity || {};
        if (!act.activityId || (act.name && act.name !== NAME) || typeof p.generation !== 'string' ||
                !/^[a-f0-9]{32}$/.test(p.generation))
            return m.respond({returnValue:false});
        handle('tick',m,p.generation);
    });
};
