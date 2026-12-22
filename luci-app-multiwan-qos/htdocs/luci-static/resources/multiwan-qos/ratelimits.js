'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require fs';
'require rpc';
'require tools.widgets as widgets';

var callInitAction = rpc.declare({
    object: 'luci',
    method: 'setInitAction',
    params: ['name', 'action'],
    expect: { result: false }
});

// Validation helper for IP/IPv6 targets
function validateTargetField(section_id, value) {
    if (!value || value.length === 0) return true;
    
    var values = Array.isArray(value) ? value : value.split(/\s+/);
    var ipv4Regex = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)(?:\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)){3})(?:\/(?:[0-9]|[1-2]\d|3[0-2]))?$/;
    var ipv6Regex = /^(?:[A-Fa-f0-9]{1,4}:){7}[A-Fa-f0-9]{1,4}$|^(?:[A-Fa-f0-9]{1,4}:){1,7}:$|^(?:[A-Fa-f0-9]{1,4}:){1,6}:[A-Fa-f0-9]{1,4}$|^(?:[A-Fa-f0-9]{1,4}:){1,5}(?::[A-Fa-f0-9]{1,4}){1,2}$|^(?:[A-Fa-f0-9]{1,4}:){1,4}(?::[A-Fa-f0-9]{1,4}){1,3}$|^(?:[A-Fa-f0-9]{1,4}:){1,3}(?::[A-Fa-f0-9]{1,4}){1,4}$|^(?:[A-Fa-f0-9]{1,4}:){1,2}(?::[A-Fa-f0-9]{1,4}){1,5}$|^[A-Fa-f0-9]{1,4}:(?::[A-Fa-f0-9]{1,4}){1,6}$|^:(?::[A-Fa-f0-9]{1,4}){1,7}$|^(?:[A-Fa-f0-9]{1,4}:){7}:$|^::$/;
    var ipv6CidrRegex = /^(?:[A-Fa-f0-9]{1,4}:){1,7}[A-Fa-f0-9]{0,4}\/(?:[0-9]|[1-9]\d|1[01]\d|12[0-8])$/;
    
    for (var i = 0; i < values.length; i++) {
        var v = values[i];
        
        // Check for set reference
        if (v.startsWith('@') || v.startsWith('!=@')) {
            var setName = v.replace(/^(!=)?@/, '');
            if (!/^[a-zA-Z0-9_]+$/.test(setName)) {
                return _('Invalid set name format: ') + v;
            }
            continue;
        }
        
        // Strip != prefix for validation
        var isNegated = v.startsWith('!=');
        var valueToValidate = isNegated ? v.substring(2) : v;
        
        // Block MAC addresses explicitly 
        var macRegex = /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/;
        if (macRegex.test(valueToValidate)) {
            return _('MAC addresses not supported: ') + v + _(' (use IP addresses instead)');
        }
        
        // Validate IP/CIDR/IPv6
        if (!ipv4Regex.test(valueToValidate) && 
            !ipv6Regex.test(valueToValidate) && 
            !ipv6CidrRegex.test(valueToValidate)) {
            return _('Invalid target format: ') + v + _(' (expected IP, IPv6, CIDR, or @setname)');
        }
    }
    
    return true;
}

function addSharedLimits(m) {
    var wans = uci.sections('multiwan-qos', 'interface')
        .filter(function(wan) { return wan.enabled !== '0'; })
        .map(function(wan) { return wan.device; });
    var s = m.section(form.TableSection, 'shared_limit', _('Shared VLAN limits'),
        _('All clients on a LAN or VLAN device share each rate across enabled QoS WANs. Only forwarded WAN traffic counts. Excess packets are dropped. Set a direction to 0 for unlimited.'));
    s.addremove = true;
    s.anonymous = true;

    var o = s.option(form.Flag, 'enabled', _('Enabled'));
    o.default = '1';
    o.rmempty = false;

    o = s.option(widgets.DeviceSelect, 'device', _('LAN or VLAN device'));
    o.noaliases = true;
    o.rmempty = false;
    o.filter = function(section_id, value) {
        return /^[a-zA-Z0-9_.-]{1,15}$/.test(value) && !['lo', '.', '..'].includes(value) &&
            !wans.some(function(wan) { return value === wan || value === 'ifb-' + wan; });
    };
    o.validate = function(section_id, value) {
        if (!value || !this.filter(section_id, value))
            return _('Select a LAN or VLAN device, such as eth0.30.');
        if (s.formvalue(section_id, 'enabled') !== '0' && s.cfgsections().some(function(id) {
            return id !== section_id && s.formvalue(id, 'enabled') !== '0' &&
                s.formvalue(id, 'device') === value;
        }))
            return _('Only one shared limit can be enabled per device.');
        return true;
    };

    function addRate(option, label) {
        var rate = s.option(form.Value, option, label);
        rate.rmempty = false;
        rate.default = '0';
        rate.datatype = 'uinteger';
        rate.validate = function(section_id, value) {
            if (!/^(0|[1-9][0-9]{0,6})$/.test(value) || Number(value) > 2500000)
                return _('Enter a whole number from 0 to 2500000 Kbit/s.');
            return true;
        };
    }
    addRate('download_limit', _('Download Limit (Kbit/s)'));
    addRate('upload_limit', _('Upload Limit (Kbit/s)'));
}

return view.extend({
    handleSaveApply: function(ev) {
        return this.handleSave(ev)
            .then(() => ui.changes.apply())
            .then(() => uci.load('multiwan-qos'))
            .then(() => uci.get_first('multiwan-qos', 'global', 'enabled'))
            .then(enabled => {
                if (enabled === '0') {
                    return fs.exec_direct('/etc/init.d/multiwan-qos', ['stop']);
                } else {
                    return fs.exec_direct('/etc/init.d/multiwan-qos', ['restart']);
                }
            })
            .then(() => {
                ui.hideModal();
                window.location.reload();
            })
            .catch(err => {
                ui.hideModal();
                ui.addNotification(null, E('p', _('Failed to save settings or update MultiWAN QoS service: ') + err.message));
            });
    },

    render: function() {
        return Promise.all([
            uci.load('multiwan-qos')
        ]).then(() => {
            var m, s, o;

            m = new form.Map('multiwan-qos', _('MultiWAN QoS Rate Limits'));
            addSharedLimits(m);

            s = m.section(form.GridSection, 'ratelimit', _('Per-IP limits'),
                _('Each matching IP address gets its own allowance, even within a subnet. A shared VLAN limit also applies if configured.'));
            s.addremove = true;
            s.anonymous = true;
            s.sortable = true;

            s.tab('general', _('General'));
            s.tab('limits', _('Limits'));

            // General tab
            o = s.taboption('general', form.Value, 'name', _('Name'));
            o.rmempty = false;
            o.placeholder = _('e.g., Guest Network Limit');

            o = s.taboption('general', form.DynamicList, 'target', _('Target Devices'));
            o.datatype = 'string';
            o.placeholder = _('192.168.1.100, !=192.168.1.77, 2001:db8::1');
            o.rmempty = false;
            o.validate = validateTargetField;
            o.write = function(section_id, formvalue) {
                // Ensure != prefix is properly formatted
                var values = formvalue.map(function(v) {
                    return v.replace(/^!(?!=)/, '!=');
                });
                return this.super('write', [section_id, values]);
            };
            var superRenderWidgetTarget = o.renderWidget;
            o.renderWidget = function(section_id, option_index, cfgvalue) {
                var widget = superRenderWidgetTarget.call(this, section_id, option_index, cfgvalue);
                var descr = E('div', { 'class': 'cbi-value-description' }, 
                    'IP/IPv6/CIDR addresses and subnets only. Exclusions: !=192.168.1.77, IP Sets: @vip_guests');
                return E('div', {}, [widget, descr]);
            };

            o = s.taboption('general', form.DynamicList, 'remote', _('Remote Devices'));
            o.datatype = 'string';
            o.placeholder = _('142.250.0.0/15, !=8.8.8.8, 2001:db8::2');
            o.rmempty = true;
            o.validate = validateTargetField;
            o.write = function(section_id, formvalue) {
                var values = formvalue.map(function(v) {
                    return v.replace(/^!(?!=)/, '!=');
                });
                return this.super('write', [section_id, values]);
            };
            var superRenderWidgetRemote = o.renderWidget;
            o.renderWidget = function(section_id, option_index, cfgvalue) {
                var widget = superRenderWidgetRemote.call(this, section_id, option_index, cfgvalue);
                var descr = E('div', { 'class': 'cbi-value-description' }, 
                    _('Optional. Apply limits only for connections to/from these remote IPs or sets.'));
                return E('div', {}, [widget, descr]);
            };

            o = s.taboption('general', form.ListValue, 'proto', _('Protocol'));
            o.value('all', _('All'));
            o.value('tcp', 'TCP');
            o.value('udp', 'UDP');
            o.value('tcpudp', 'TCP & UDP');
            o.value('icmp', 'ICMP');
            o.default = 'all';
            o.rmempty = true;

            o = s.taboption('general', form.Value, 'ports', _('Remote Ports'));
            o.datatype = 'string';
            o.placeholder = _('80 443 27015-27030');
            o.rmempty = true;
            o.depends('proto', 'tcp');
            o.depends('proto', 'udp');
            o.depends('proto', 'tcpudp');
            var superRenderWidgetPorts = o.renderWidget;
            o.renderWidget = function(section_id, option_index, cfgvalue) {
                var widget = superRenderWidgetPorts.call(this, section_id, option_index, cfgvalue);
                var descr = E('div', { 'class': 'cbi-value-description' }, 
                    _('Optional. Space-separated ports or port ranges. Requires TCP or UDP protocol selection.'));
                return E('div', {}, [widget, descr]);
            };

            o = s.taboption('general', form.Flag, 'enabled', _('Enabled'));
            o.default = '1';
            o.rmempty = false;
            o.editable = true;

            // Limits tab
            o = s.taboption('limits', form.Value, 'download_limit', _('Download Limit (Kbit/s)'));

            o.datatype = 'uinteger';
            o.placeholder = _('10000');
            o.default = '10000';
            o.validate = function(section_id, value) {
                if (!value) return true;
                var intVal = parseInt(value);
                if (intVal < 0 || intVal > 100000000) {
                    return _('Must be between 0 and 100000000 Kbit/s');
                }
                return true;
            };
            var superRenderWidgetDownload = o.renderWidget;
            o.renderWidget = function(section_id, option_index, cfgvalue) {
                var widget = superRenderWidgetDownload.call(this, section_id, option_index, cfgvalue);
                var descr = E('div', { 'class': 'cbi-value-description' }, _('Traffic TO device. 0 = unlimited'));
                return E('div', {}, [widget, descr]);
            };

            o = s.taboption('limits', form.Value, 'upload_limit', _('Upload Limit (Kbit/s)'));
            o.datatype = 'uinteger';
            o.placeholder = _('10000');
            o.default = '10000';
            o.validate = function(section_id, value) {
                if (!value) return true;
                var intVal = parseInt(value);
                if (intVal < 0 || intVal > 100000000) {
                    return _('Must be between 0 and 100000000 Kbit/s');
                }
                return true;
            };
            var superRenderWidgetUpload = o.renderWidget;
            o.renderWidget = function(section_id, option_index, cfgvalue) {
                var widget = superRenderWidgetUpload.call(this, section_id, option_index, cfgvalue);
                var descr = E('div', { 'class': 'cbi-value-description' }, _('Traffic FROM device. 0 = unlimited'));
                return E('div', {}, [widget, descr]);
            };

            o = s.taboption('limits', form.Value, 'burst_factor', _('Burst Factor'));
            o.placeholder = _('1.0');
            o.default = '1.0';
            o.validate = function(section_id, value) {
                if (!value || value === '') return true;
                
                // Only allow digits, comma, and period
                if (!/^[0-9,\.]+$/.test(value)) {
                    return _('Only digits and decimal separators allowed');
                }
                
                // Accept both comma and period as decimal separator
                var normalizedValue = value.replace(',', '.');
                
                // Validate decimal format
                if (!/^\d*\.?\d*$/.test(normalizedValue)) {
                    return _('Invalid decimal format');
                }
                
                var floatVal = parseFloat(normalizedValue);
                if (isNaN(floatVal) || floatVal < 0.0 || floatVal > 10.0) {
                    return _('Must be between 0.0 and 10.0 (0 = no burst)');
                }
                return true;
            };
            o.write = function(section_id, formvalue) {
                // Normalize comma to period before saving
                if (formvalue) {
                    formvalue = formvalue.replace(',', '.');
                }
                return this.super('write', [section_id, formvalue]);
            };
            var superRenderWidgetBurst = o.renderWidget;
            o.renderWidget = function(section_id, option_index, cfgvalue) {
                var widget = superRenderWidgetBurst.call(this, section_id, option_index, cfgvalue);
                var descr = E('div', { 'class': 'cbi-value-description' }, _('0 = no burst (strict), 1.0 = rate as burst, higher = more burst'));
                return E('div', {}, [widget, descr]);
            };

            // Custom modal title
            s.modaltitle = function(section_id) {
                var name = uci.get('multiwan-qos', section_id, 'name');
                if (name) {
                    return _('Edit Rate Limit: %s').format(name);
                }
                return _('Add Rate Limit');
            };

            return m.render();
        });
    }
});
