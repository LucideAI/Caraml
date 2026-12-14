let add x y = x + y
let inc = add 1
let () = print_int (inc 41); print_newline ()
let twice f x = f (f x)
let () = print_int (twice inc 0); print_newline ()
let compose f g x = f (g x)
let () = print_int (compose inc (fun x -> x * 2) 5); print_newline ()
let apply_n n f x =
  let rec go i acc = if i = 0 then acc else go (i - 1) (f acc) in
  go n x
let () = print_int (apply_n 10 (fun x -> x + 3) 0); print_newline ()
let k = fun x -> fun _ -> x
let () = print_int (k 7 "ignored"); print_newline ()
let unit_fn () = 99
let () = print_int (unit_fn ()); print_newline ()
