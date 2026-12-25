# WebUSB, WebHID, Web Serial and Web Bluetooth device lists

Track R1 record group `device-access` (review: draft). Machine-readable records: [`device-access.json`](device-access.json). Profile fields: `devices.usb`, `devices.serial`, `devices.hid`, `devices.bluetooth`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`Bluetooth.getAvailability()`](https://bluetooth.spec.whatwg.org/#dom-bluetooth-getavailability) | `Promise<boolean>` | Window | yes | boolean; promise: true [idl-only] | `bluetooth/` |
| [`Bluetooth.getDevices()`](https://bluetooth.spec.whatwg.org/#dom-bluetooth-getdevices) | `Promise<sequence<BluetoothDevice>>` | Window | yes | array; promise: true; items: BluetoothDevice [idl-only] | `bluetooth/` |
| [`HID.getDevices()`](https://hid.spec.whatwg.org/#dom-hid-getdevices) | `Promise<sequence<HIDDevice>>` | Window, DedicatedWorker, ServiceWorker | yes | array; promise: true; items: HIDDevice [idl-only] | `webhid/` |
| [`HIDDevice.collections`](https://hid.spec.whatwg.org/#dom-hiddevice-collections) | `FrozenArray<HIDCollectionInfo>` | Window, DedicatedWorker, ServiceWorker | yes | array; items: HIDCollectionInfo [idl-only] | `webhid/` |
| [`HIDDevice.productId`](https://hid.spec.whatwg.org/#dom-hiddevice-productid) | `unsigned short` | Window, DedicatedWorker, ServiceWorker | yes | integer; range: {"min":0,"max":65535} [idl-only] | `webhid/` |
| [`HIDDevice.productName`](https://hid.spec.whatwg.org/#dom-hiddevice-productname) | `DOMString` | Window, DedicatedWorker, ServiceWorker | yes | string [idl-only] | `webhid/` |
| [`HIDDevice.vendorId`](https://hid.spec.whatwg.org/#dom-hiddevice-vendorid) | `unsigned short` | Window, DedicatedWorker, ServiceWorker | yes | integer; range: {"min":0,"max":65535} [idl-only] | `webhid/` |
| [`navigator.bluetooth`](https://bluetooth.spec.whatwg.org/#dom-navigator-bluetooth) | `Bluetooth` | Window | yes | object; interface: Bluetooth [idl-only] | `bluetooth/` |
| [`navigator.hid`](https://hid.spec.whatwg.org/#dom-navigator-hid) | `HID` | Window, DedicatedWorker, ServiceWorker | yes | object; interface: HID [idl-only] | `webhid/` |
| [`navigator.serial`](https://serial.spec.whatwg.org/#dom-navigator-serial) | `Serial` | Window, DedicatedWorker | yes | object; interface: Serial [idl-only] | `serial/` |
| [`navigator.usb`](https://usb.spec.whatwg.org/#dom-navigator-usb) | `USB` | Window, Worker | yes | object; interface: USB [idl-only] | `webusb/` |
| [`Serial.getPorts()`](https://serial.spec.whatwg.org/#dom-serial-getports) | `Promise<sequence<SerialPort>>` | Window, DedicatedWorker | yes | array; promise: true; items: SerialPort [idl-only] | `serial/` |
| [`SerialPort.connected`](https://serial.spec.whatwg.org/#dom-serialport-connected) | `boolean` | Window, DedicatedWorker | yes | boolean [idl-only] | `serial/` |
| [`SerialPort.getInfo()`](https://serial.spec.whatwg.org/#dom-serialport-getinfo) | `SerialPortInfo` | Window, DedicatedWorker | yes | object; interface: SerialPortInfo [idl-only] | `serial/` |
| [`SerialPortInfo.bluetoothServiceClassId`](https://serial.spec.whatwg.org/#dom-serialportinfo-bluetoothserviceclassid) | `BluetoothServiceUUID` | via SerialPort.getInfo() |  | object; interface: BluetoothServiceUUID [idl-only] | `serial/` |
| [`SerialPortInfo.usbProductId`](https://serial.spec.whatwg.org/#dom-serialportinfo-usbproductid) | `unsigned short` | via SerialPort.getInfo() |  | integer; range: {"min":0,"max":65535} [idl-only] | `serial/` |
| [`SerialPortInfo.usbVendorId`](https://serial.spec.whatwg.org/#dom-serialportinfo-usbvendorid) | `unsigned short` | via SerialPort.getInfo() |  | integer; range: {"min":0,"max":65535} [idl-only] | `serial/` |
| [`USB.getDevices()`](https://usb.spec.whatwg.org/#dom-usb-getdevices) | `Promise<sequence<USBDevice>>` | Window, Worker | yes | array; promise: true; items: USBDevice [idl-only] | `webusb/` |
| [`USBDevice.deviceClass`](https://usb.spec.whatwg.org/#dom-usbdevice-deviceclass) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.deviceProtocol`](https://usb.spec.whatwg.org/#dom-usbdevice-deviceprotocol) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.deviceSubclass`](https://usb.spec.whatwg.org/#dom-usbdevice-devicesubclass) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.deviceVersionMajor`](https://usb.spec.whatwg.org/#dom-usbdevice-deviceversionmajor) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.deviceVersionMinor`](https://usb.spec.whatwg.org/#dom-usbdevice-deviceversionminor) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.deviceVersionSubminor`](https://usb.spec.whatwg.org/#dom-usbdevice-deviceversionsubminor) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.manufacturerName`](https://usb.spec.whatwg.org/#dom-usbdevice-manufacturername) | `DOMString?` | Window, Worker | yes | string? [idl-only] | `webusb/` |
| [`USBDevice.productId`](https://usb.spec.whatwg.org/#dom-usbdevice-productid) | `unsigned short` | Window, Worker | yes | integer; range: {"min":0,"max":65535} [idl-only] | `webusb/` |
| [`USBDevice.productName`](https://usb.spec.whatwg.org/#dom-usbdevice-productname) | `DOMString?` | Window, Worker | yes | string? [idl-only] | `webusb/` |
| [`USBDevice.serialNumber`](https://usb.spec.whatwg.org/#dom-usbdevice-serialnumber) | `DOMString?` | Window, Worker | yes | string? [idl-only] | `webusb/` |
| [`USBDevice.usbVersionMajor`](https://usb.spec.whatwg.org/#dom-usbdevice-usbversionmajor) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.usbVersionMinor`](https://usb.spec.whatwg.org/#dom-usbdevice-usbversionminor) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.usbVersionSubminor`](https://usb.spec.whatwg.org/#dom-usbdevice-usbversionsubminor) | `octet` | Window, Worker | yes | integer; range: {"min":0,"max":255} [idl-only] | `webusb/` |
| [`USBDevice.vendorId`](https://usb.spec.whatwg.org/#dom-usbdevice-vendorid) | `unsigned short` | Window, Worker | yes | integer; range: {"min":0,"max":65535} [idl-only] | `webusb/` |

## Member-level WPT files (filename or text match)

- `Bluetooth.getAvailability()`: `bluetooth/bidi/adapter/adapter-absent-getAvailability.https.window.js`, `bluetooth/bidi/adapter/adapter-powered-off-getAvailability.https.window.js`, `bluetooth/bidi/adapter/adapter-powered-on-getAvailability.https.window.js`, `bluetooth/bidi/adapter/cross-origin-iframe-getAvailability.sub.https.window.js`
- `Bluetooth.getDevices()`: `bluetooth/bidi/device/forget/getDevices.https.window.js`
- `HID.getDevices()`: `webhid/hid-allowed-by-permissions-policy-attribute-redirect-on-load.https.sub.html`, `webhid/hid-allowed-by-permissions-policy-attribute.https.sub.html`, `webhid/hid-allowed-by-permissions-policy.https.sub.html`, `webhid/unload-iframe.https.window.js`
- `navigator.bluetooth`: `bluetooth/bidi/getDevices/returns-same-bluetooth-device-object.https.window.js`, `bluetooth/bidi/idl/idl-Bluetooth.https.window.js`, `bluetooth/bidi/idl/idl-BluetoothDevice.https.window.js`, `bluetooth/bidi/idl/idl-BluetoothUUID.window.js`, `bluetooth/bidi/idl/idl-NavigatorBluetooth.https.window.js`, `bluetooth/bidi/idl/idl-NavigatorBluetooth.window.js`
- `navigator.hid`: `webhid/hid-allowed-by-permissions-policy-attribute-redirect-on-load.https.sub.html`, `webhid/hid-allowed-by-permissions-policy-attribute.https.sub.html`, `webhid/hid-allowed-by-permissions-policy.https.sub.html`, `webhid/idlharness.https.any.js`, `webhid/unload-iframe.https.window.js`
- `navigator.serial`: `serial/getPorts/sandboxed_iframe.https.window.js`, `serial/idlharness.https.any.js`, `serial/requestPort/sandboxed_iframe.https.window.js`, `serial/serial-allowed-by-permissions-policy-attribute-redirect-on-load.https.sub.html`, `serial/serial-allowed-by-permissions-policy-attribute.https.sub.html`, `serial/serial-allowed-by-permissions-policy.https.sub.html`, +7 more
- `navigator.usb`: `webusb/getDevices/reject_opaque_origin.https.html`, `webusb/getDevices/sandboxed_iframe.https.window.js`, `webusb/idlharness.https.any.js`, `webusb/insecure-context.any.js`, `webusb/protected-interface-classes.https.any.js`, `webusb/requestDevice/reject_opaque_origin.https.html`, +22 more
- `Serial.getPorts()`: `serial/serial-allowed-by-permissions-policy-attribute-redirect-on-load.https.sub.html`, `serial/serial-allowed-by-permissions-policy-attribute.https.sub.html`, `serial/serial-allowed-by-permissions-policy.https.sub.html`, `serial/serial-default-permissions-policy.https.sub.html`, `serial/serial-disabled-by-permissions-policy.https.sub.html`
- `SerialPort.connected`: `serial/serialPort_disconnect-manual.https.html`, `serial/serialPort_loopback_BreakError-manual.https.html`, `serial/serialPort_loopback_BufferOverrunError-manual.https.html`, `serial/serialPort_loopback_flowControl-manual.https.html`, `serial/serialPort_loopback-manual.https.html`
- `USB.getDevices()`: `webusb/getDevices/reject_opaque_origin.https.html`, `webusb/usb-allowed-by-permissions-policy-attribute-redirect-on-load.https.sub.html`, `webusb/usb-allowed-by-permissions-policy-attribute.https.sub.html`, `webusb/usb-allowed-by-permissions-policy.https.sub.html`, `webusb/usb-default-permissions-policy.https.sub.html`, `webusb/usb-disabled-by-permissions-policy.https.sub.html`, +3 more
- `USBDevice.deviceClass`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.deviceProtocol`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.deviceSubclass`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.deviceVersionMajor`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.deviceVersionMinor`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.deviceVersionSubminor`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.manufacturerName`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.productId`: `webusb/protected-interface-classes.https.any.js`, `webusb/usb.https.window.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.productName`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.serialNumber`: `webusb/protected-interface-classes.https.any.js`, `webusb/usb.https.window.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.usbVersionMajor`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.usbVersionMinor`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.usbVersionSubminor`: `webusb/protected-interface-classes.https.any.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
- `USBDevice.vendorId`: `webusb/protected-interface-classes.https.any.js`, `webusb/usb.https.window.js`, `webusb/usbDevice_controlTransferIn-manual.https.html`
