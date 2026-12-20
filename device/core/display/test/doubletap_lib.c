/* Stand-in for libapp_util.so in the double-tap host test: calls DJI's G3 toggles and the G2
 * tap entry through its PLT, as UserInputManager::handleUserInput does. The targets are the driver's.
 * SPDX-License-Identifier: AGPL-3.0-or-later */
long _ZN10VstManager29triggerNormalVstToggleRequestEv(void *self);
long _ZN10VstManager27handleUserInputByTappingImuEv(void *self);
long _ZN16VirtualLvManager32triggerVirtualToggleRequestByIMUEv(void *self);

long tap_vst(void *self) { return _ZN10VstManager29triggerNormalVstToggleRequestEv(self); }
long tap_g2(void *self) { return _ZN10VstManager27handleUserInputByTappingImuEv(self); }
long tap_vlv(void *self) { return _ZN16VirtualLvManager32triggerVirtualToggleRequestByIMUEv(self); }
