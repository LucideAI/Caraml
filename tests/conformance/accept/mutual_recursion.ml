let rec even n = if n = 0 then true else odd (n - 1)
and odd n = if n = 0 then false else even (n - 1)
let () = print_endline (string_of_bool (even 10))
let () = print_endline (string_of_bool (odd 7))
let f n =
  let rec ping k = if k = 0 then "ping" else pong (k - 1)
  and pong k = if k = 0 then "pong" else ping (k - 1) in
  ping n
let () = print_endline (f 3)
