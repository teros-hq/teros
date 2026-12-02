import React, { useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';
import { nativeDriver } from '../lib/nativeDriver';
import Svg, { Circle } from 'react-native-svg';
import { useColors } from './mca/primitives/useColors';

interface TerosLoadingProps {
  size?: number;
  color?: string;
}

/**
 * TerosLoading — the mark turning, for a load.
 *
 * DS v0.3.0 rule 20: the six dots never light up in turn as a sign of
 * activity (that read as "thinking", which is the TerosThinking dot). The
 * continuous turn of the whole mark (`motion.durationSpin`, 2400 ms, linear)
 * is an available motion that carries no state, so a load is the mark, whole,
 * turning slowly.
 */
export function TerosLoading({ size = 24, color }: TerosLoadingProps) {
  // Bug 2026-10-06: the default resolves the ACTIVE theme's accent, so a
  // forgotten prop can never draw a dark-on-dark mark.
  const c = useColors();
  const resolvedColor = color ?? c.accent;
  const turn = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(turn, { toValue: 1, duration: 2400, easing: Easing.linear, useNativeDriver: nativeDriver }),
    );
    loop.start();
    return () => loop.stop();
  }, [turn]);

  // The six points of the mark (DS.mark geometry, hexagon).
  const padding = size * 0.15;
  const innerSize = size - padding * 2;
  const points = [
    { x: size / 2, y: padding },
    { x: size - padding - innerSize * 0.067, y: padding + innerSize * 0.25 },
    { x: size - padding - innerSize * 0.067, y: padding + innerSize * 0.75 },
    { x: size / 2, y: size - padding },
    { x: padding + innerSize * 0.067, y: padding + innerSize * 0.75 },
    { x: padding + innerSize * 0.067, y: padding + innerSize * 0.25 },
  ];
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={{ width: size, height: size, transform: [{ rotate }] }}>
        <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {points.map((point, i) => (
            <Circle key={i} cx={point.x} cy={point.y} r={size * 0.08} fill={resolvedColor} />
          ))}
        </Svg>
      </Animated.View>
    </View>
  );
}
